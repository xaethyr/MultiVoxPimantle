import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeReedSolomon,
  computeFormatBits,
  generateQrMatrix,
  renderQrSvg
} from '../src/core/qr-code.js';

test('computeFormatBits matches ISO 18004 EC Level L format strings', () => {
  // Known ISO/IEC 18004 format strings for EC level L (01):
  // Mask 0 -> 111011111000100 (0x77c4)
  // Mask 1 -> 111001011110011 (0x72f3)
  // Mask 4 -> 110011000101111 (0x662f)
  assert.equal(computeFormatBits(0), 0x77c4);
  assert.equal(computeFormatBits(1), 0x72f3);
  assert.equal(computeFormatBits(4), 0x662f);
});

test('computeReedSolomon matches standard QR v1-L test vector ("HELLO WORLD" data)', () => {
  // ISO/IEC 18004 Version 1-M example check (first 16 data codewords -> 10 EC codewords)
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
  const ec = computeReedSolomon(data, 10);
  assert.deepEqual(ec, [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
});

test('generateQrMatrix produces valid finder patterns and scales versions for URLs', () => {
  const shortMat = generateQrMatrix('http://192.168.1.5:8765/?room=K7MX');
  assert.equal(shortMat.length, 29); // Version 3 (34 bytes -> fits v3-L capacity 53)

  // Verify top-left 7x7 finder pattern outer ring and 3x3 center
  for (let i = 0; i < 7; i++) {
    assert.equal(shortMat[0][i], true);
    assert.equal(shortMat[6][i], true);
    assert.equal(shortMat[i][0], true);
    assert.equal(shortMat[i][6], true);
  }
  assert.equal(shortMat[1][1], false);
  assert.equal(shortMat[3][3], true);

  // Longer Cloudflare tunnel URL
  const longUrl = 'https://some-random-tunnel-name.trycloudflare.com/?room=ABCD';
  const longMat = generateQrMatrix(longUrl);
  assert.ok(longMat.length >= 33);
});

test('renderQrSvg returns valid crisp SVG markup', () => {
  const svg = renderQrSvg('https://example.com/?room=TEST', { sizePx: 148 });
  assert.ok(svg.startsWith('<svg '));
  assert.ok(svg.includes('width="148"'));
  assert.ok(svg.includes('<path d="'));
  assert.ok(svg.endsWith('</svg>'));
});
