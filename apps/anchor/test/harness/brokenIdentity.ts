import { ecdsa } from '@noble/curves/abstract/weierstrass.js';
import { p384 } from '@noble/curves/nist.js';
import { sha512 } from '@noble/hashes/sha2.js';
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js';
import { concatBytes } from '@noble/post-quantum/utils.js';
import { toBase64 } from '../../utils/e2ee';

const sized = (part: Uint8Array) => {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(part.length);
  return concatBytes(size, part);
};

/** A correctly signed identity whose `half` of the key exchange isn't a key at all. */
export function brokenIdentity(handle: string, half: 'kem' | 'kemEc') {
  const dsa = ml_dsa87.keygen();
  const dsaEc = p384.keygen();
  const kem = half === 'kem' ? new Uint8Array(1568).fill(255) : ml_kem1024.keygen().publicKey;
  const kemEc = half === 'kemEc' ? new Uint8Array(49).fill(255) : p384.keygen().publicKey;
  const keys = concatBytes(kem, kemEc, dsa.publicKey, dsaEc.publicKey);

  const signed = [Buffer.from('novarum e2ee v1 identity'), Buffer.from(handle), keys].map(sized);
  const digest = sha512(concatBytes(...signed));
  return {
    fingerprint: toBase64(digest),
    bundle: toBase64(
      concatBytes(
        keys,
        ml_dsa87.sign(digest, dsa.secretKey),
        ecdsa(p384.Point, sha512).sign(digest, dsaEc.secretKey)
      )
    ),
  };
}
