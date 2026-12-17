import { createECDH, createHmac, createPrivateKey, createHash, sign, verify } from 'node:crypto';

const day=86400000;
const order=0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const hash=value=>createHash('sha256').update(value).digest('hex');

export function offlineSigner(secret) {
  const seed=createHmac('sha256',secret).update('ficha-interativa:offline-es256:v1').digest('hex');
  const scalar=Buffer.from((BigInt('0x'+seed)%(order-1n)+1n).toString(16).padStart(64,'0'),'hex');
  const curve=createECDH('prime256v1');
  curve.setPrivateKey(scalar);
  const point=curve.getPublicKey();
  const publicKey={kty:'EC',crv:'P-256',x:point.subarray(1,33).toString('base64url'),y:point.subarray(33).toString('base64url')};
  const privateKey=createPrivateKey({key:{...publicKey,d:scalar.toString('base64url')},format:'jwk'});
  const options={key:privateKey,dsaEncoding:'ieee-p1363'};
  return {
    publicKey,
    issue(claims) {
      const payload=Buffer.from(JSON.stringify(claims));
      return payload.toString('base64url')+'.'+sign('sha256',payload,options).toString('base64url');
    },
    read(token) {
      if(typeof token!=='string' || token.length>2048 || !/^[\w-]+\.[\w-]+$/.test(token)) return null;
      const [value,signature]=token.split('.');
      const payload=Buffer.from(value,'base64url');
      const proof=Buffer.from(signature,'base64url');
      if(proof.length!==64 || !verify('sha256',payload,options,proof)) return null;
      try { return JSON.parse(payload); } catch { return null; }
    },
  };
}

export function offlineVersion(workout) {
  const content=hash(JSON.stringify({goal:workout.goal,days:workout.days.map(day=>{
    const groups=new Map();
    return {...day,exercises:day.exercises.map(item=>({...item,groupKey:item.groupKey ?
      (groups.has(item.groupKey)?groups.get(item.groupKey):groups.set(item.groupKey,groups.size+1).get(item.groupKey)) : null}))};
  })}));
  return {content,version:hash(JSON.stringify([workout.workoutId,content,workout.studentName,workout.brand]))};
}

export const bundleDigest=bundle=>hash(JSON.stringify(bundle));
export const offlineExpiry=(expiresAt,now)=>Math.min(Date.parse(expiresAt),now+day);
