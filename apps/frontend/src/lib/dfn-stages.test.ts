import { describe, expect, test } from 'bun:test';
import { withoutErbOnlyStage } from './dfn-stages';

const store = [0x41, 0x80, 0x80, 0x80, 0x8d, 0x04, 0x36, 0x02, 0xb0, 0x04];
const wasm = (...parts: number[][]) => new Uint8Array(parts.flat()).buffer;

// the i32.const's value read back as the float it stores
const storedDb = (bytes: Uint8Array, at: number) => {
  let bits = 0;
  for (let i = 0; i < 5; i++) bits |= (bytes[at + 1 + i] & 0x7f) << (7 * i);
  return new Float32Array(new Uint32Array([bits >>> 0]).buffer)[0];
};

describe('withoutErbOnlyStage', () => {
  test('raises the second stage cutoff from 20 to 30dB', () => {
    const bytes = new Uint8Array(withoutErbOnlyStage(wasm([0x00, 0x41, 0x7f], store, [0x0b])));
    expect(storedDb(new Uint8Array(wasm(store)), 0)).toBe(20);
    expect(storedDb(bytes, 3)).toBe(30);
    expect([...bytes.slice(0, 3)]).toEqual([0x00, 0x41, 0x7f]);
    expect([...bytes.slice(9)]).toEqual([0x36, 0x02, 0xb0, 0x04, 0x0b]);
  });

  test('leaves builds it does not recognise alone', () => {
    const other = wasm([0x41, 0x80, 0x80, 0x80, 0x8d, 0x04, 0x36, 0x02, 0xb4, 0x04]);
    expect([...new Uint8Array(withoutErbOnlyStage(other.slice(0)))]).toEqual([
      ...new Uint8Array(other),
    ]);
    const twice = wasm(store, store);
    expect([...new Uint8Array(withoutErbOnlyStage(twice.slice(0)))]).toEqual([
      ...new Uint8Array(twice),
    ]);
  });
});
