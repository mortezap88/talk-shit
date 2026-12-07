/**
 * Minimal, spec-compliant EBML / WebM muxer for raw Opus packets (`A_OPUS`).
 * Used with WebCodecs `AudioEncoder` so completed voice patches are packaged
 * as self-contained compressed `.webm` audio (~10x smaller than raw WAV).
 */

export interface OpusPacketInput {
  data: Uint8Array;
  timestampUs: number;
  durationUs?: number;
}

const textEncoder = new TextEncoder();

function encodeVintLength(length: number): Uint8Array {
  if (length <= 0x7e) {
    return new Uint8Array([0x80 | length]);
  }
  if (length <= 0x3ffe) {
    return new Uint8Array([0x40 | (length >> 8), length & 0xff]);
  }
  if (length <= 0x1ffffe) {
    return new Uint8Array([
      0x20 | (length >> 16),
      (length >> 8) & 0xff,
      length & 0xff,
    ]);
  }
  return new Uint8Array([
    0x10 | ((length >>> 24) & 0x0f),
    (length >> 16) & 0xff,
    (length >> 8) & 0xff,
    length & 0xff,
  ]);
}

function encodeUint(value: number): Uint8Array {
  const n = Math.max(0, Math.floor(value));
  if (n <= 0xff) return new Uint8Array([n]);
  if (n <= 0xffff) return new Uint8Array([(n >> 8) & 0xff, n & 0xff]);
  if (n <= 0xffffff) {
    return new Uint8Array([(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]);
  }
  if (n <= 0xffffffff) {
    return new Uint8Array([
      (n >>> 24) & 0xff,
      (n >> 16) & 0xff,
      (n >> 8) & 0xff,
      n & 0xff,
    ]);
  }
  const hi = Math.floor(n / 0x100000000);
  const lo = n >>> 0;
  const hiBytes = encodeUint(hi);
  const out = new Uint8Array(hiBytes.length + 4);
  out.set(hiBytes, 0);
  out[hiBytes.length] = (lo >>> 24) & 0xff;
  out[hiBytes.length + 1] = (lo >> 16) & 0xff;
  out[hiBytes.length + 2] = (lo >> 8) & 0xff;
  out[hiBytes.length + 3] = lo & 0xff;
  return out;
}

function encodeFloat64(value: number): Uint8Array {
  const buf = new ArrayBuffer(8);
  new DataView(buf).setFloat64(0, value, false);
  return new Uint8Array(buf);
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function ebmlElement(idBytes: number[], payload: Uint8Array): Uint8Array {
  const id = new Uint8Array(idBytes);
  const len = encodeVintLength(payload.length);
  return concatBytes([id, len, payload]);
}

export function buildOpusHead(
  inputSampleRate = 16000,
  channels = 1,
  preSkip = 312
): Uint8Array {
  const buf = new ArrayBuffer(19);
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);
  bytes.set(textEncoder.encode('OpusHead'), 0);
  view.setUint8(8, 1); // version
  view.setUint8(9, channels);
  view.setUint16(10, preSkip, true); // pre-skip in 48kHz samples
  view.setUint32(12, inputSampleRate, true);
  view.setInt16(16, 0, true); // output gain
  view.setUint8(18, 0); // channel mapping family 0 (mono/stereo)
  return bytes;
}

function readPreSkipFromOpusHead(opusHead: Uint8Array): number {
  if (opusHead.length >= 12) {
    return new DataView(
      opusHead.buffer,
      opusHead.byteOffset,
      opusHead.byteLength
    ).getUint16(10, true);
  }
  return 312;
}

export function muxOpusPacketsToWebm(params: {
  packets: OpusPacketInput[];
  inputSampleRate?: number;
  channels?: number;
  opusHead?: Uint8Array;
}): Uint8Array {
  const channels = params.channels ?? 1;
  const inputSampleRate = params.inputSampleRate ?? 16000;
  const opusHead =
    params.opusHead && params.opusHead.length >= 19
      ? params.opusHead
      : buildOpusHead(inputSampleRate, channels, 312);

  const preSkip = readPreSkipFromOpusHead(opusHead);
  const codecDelayNs = Math.round((preSkip * 1_000_000_000) / 48000);
  const seekPreRollNs = 80_000_000; // 80ms per WebM Opus spec

  const packets = params.packets;
  const baseTimestampUs = packets.length > 0 ? packets[0].timestampUs : 0;
  const lastPacket = packets.length > 0 ? packets[packets.length - 1] : null;
  const totalDurationMs = lastPacket
    ? Math.max(
        1,
        Math.round(
          (lastPacket.timestampUs -
            baseTimestampUs +
            (lastPacket.durationUs ?? 20_000)) /
            1000
        )
      )
    : 0;

  // 1. EBML Header
  const ebmlHeader = ebmlElement(
    [0x1a, 0x45, 0xdf, 0xa3],
    concatBytes([
      ebmlElement([0x42, 0x86], encodeUint(1)), // EBMLVersion
      ebmlElement([0x42, 0xf7], encodeUint(1)), // EBMLReadVersion
      ebmlElement([0x42, 0xf2], encodeUint(4)), // EBMLMaxIDLength
      ebmlElement([0x42, 0xf3], encodeUint(8)), // EBMLMaxSizeLength
      ebmlElement([0x42, 0x82], textEncoder.encode('webm')), // DocType
      ebmlElement([0x42, 0x87], encodeUint(4)), // DocTypeVersion
      ebmlElement([0x42, 0x85], encodeUint(2)), // DocTypeReadVersion
    ])
  );

  // 2. Segment -> Info
  const info = ebmlElement(
    [0x15, 0x49, 0xa9, 0x66],
    concatBytes([
      ebmlElement([0x2a, 0xd7, 0xb1], encodeUint(1_000_000)), // TimestampScale = 1ms
      ebmlElement([0x4d, 0x80], textEncoder.encode('aling')), // MuxingApp
      ebmlElement([0x57, 0x41], textEncoder.encode('aling')), // WritingApp
      ...(totalDurationMs > 0
        ? [ebmlElement([0x44, 0x89], encodeFloat64(totalDurationMs))]
        : []),
    ])
  );

  // 3. Segment -> Tracks -> TrackEntry (A_OPUS)
  const audioDetails = ebmlElement(
    [0xe1],
    concatBytes([
      ebmlElement([0xb5], encodeFloat64(48000)), // Opus always decodes at 48kHz
      ebmlElement([0x9f], encodeUint(channels)), // Channels
      ebmlElement([0x62, 0x64], encodeUint(16)), // BitDepth
    ])
  );

  const trackEntry = ebmlElement(
    [0xae],
    concatBytes([
      ebmlElement([0xd7], encodeUint(1)), // TrackNumber
      ebmlElement([0x73, 0xc5], encodeUint(1)), // TrackUID
      ebmlElement([0x83], encodeUint(2)), // TrackType: 2 = Audio
      ebmlElement([0x86], textEncoder.encode('A_OPUS')), // CodecID
      ebmlElement([0x63, 0xa2], opusHead), // CodecPrivate
      ebmlElement([0x56, 0xaa], encodeUint(codecDelayNs)), // CodecDelay
      ebmlElement([0x56, 0xbb], encodeUint(seekPreRollNs)), // SeekPreRoll
      audioDetails,
    ])
  );

  const tracks = ebmlElement([0x16, 0x54, 0xae, 0x6b], trackEntry);

  // 4. Segment -> Clusters (split every 25,000 ms so signed 16-bit relative timestamps never overflow)
  const clusters: Uint8Array[] = [];
  let currentClusterStartMs = 0;
  let currentBlocks: Uint8Array[] = [];

  const flushCluster = () => {
    if (currentBlocks.length === 0) return;
    const clusterPayload = concatBytes([
      ebmlElement([0xe7], encodeUint(currentClusterStartMs)),
      ...currentBlocks,
    ]);
    clusters.push(ebmlElement([0x1f, 0x43, 0xb6, 0x75], clusterPayload));
    currentBlocks = [];
  };

  for (const pkt of packets) {
    const absMs = Math.max(0, Math.round((pkt.timestampUs - baseTimestampUs) / 1000));
    if (currentBlocks.length === 0) {
      currentClusterStartMs = absMs;
    } else if (absMs - currentClusterStartMs >= 25_000) {
      flushCluster();
      currentClusterStartMs = absMs;
    }

    const relMs = Math.max(-32768, Math.min(32767, absMs - currentClusterStartMs));
    const block = new Uint8Array(4 + pkt.data.length);
    block[0] = 0x81; // Track 1 (VINT)
    block[1] = (relMs >> 8) & 0xff;
    block[2] = relMs & 0xff;
    block[3] = 0x80; // Keyframe flag
    block.set(pkt.data, 4);

    currentBlocks.push(ebmlElement([0xa3], block));
  }
  flushCluster();

  const segmentPayload = concatBytes([info, tracks, ...clusters]);
  const segment = ebmlElement([0x18, 0x53, 0x80, 0x67], segmentPayload);

  return concatBytes([ebmlHeader, segment]);
}
