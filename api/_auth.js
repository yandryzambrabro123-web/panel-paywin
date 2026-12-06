// Candado de las funciones de Win (05-dic-2026). Antes, cualquiera que supiera la dirección podía
// llamar a /api/... directo (mandar mensajes a los grupos, sacar VIPs, gastar créditos de IA).
//
// Quién puede pasar:
//  - El panel: manda en la cabecera "x-pase" el pase de sesión que el Apps Script del Sheet le dio
//    al iniciar sesión ("vence.firma", firmado con PASE_SECRET, el mismo secreto que tiene Secreto.js
//    en el Apps Script).
//  - El bot de WhatsApp (Railway): manda "x-pase" con la llave de servidores SHEETS_TOKEN.
//  - Vercel Cron: manda "Authorization: Bearer CRON_SECRET".
//
// Mientras la variable EXIGIR_PASE_API no sea "1" en Vercel, se deja pasar todo (modo transición) y solo
// se anota en los logs quién llega sin pase. Para cerrar: EXIGIR_PASE_API = 1 en Vercel.
const crypto = require('crypto');

function firmar(texto, secreto) {
  return crypto.createHmac('sha256', secreto).update(texto, 'utf8').digest('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function iguales(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function paseValido(pase) {
  pase = String(pase || '');
  if (!pase) return false;
  const llave = String(process.env.SHEETS_TOKEN || '').trim();
  if (llave && iguales(pase, llave)) return true;
  const secreto = String(process.env.PASE_SECRET || '').trim();
  const partes = pase.split('.');
  if (!secreto || partes.length !== 2) return false;
  const vence = Number(partes[0]);
  if (!vence || vence < Date.now()) return false;
  return iguales(firmar(partes[0], secreto), partes[1]);
}

// Devuelve true si la petición puede seguir; si no, ya respondió 401.
function autorizar(req, res) {
  const h = (req && req.headers) || {};
  const cron = String(process.env.CRON_SECRET || '').trim();
  if (cron && h.authorization && iguales(h.authorization, 'Bearer ' + cron)) return true;
  if (paseValido(h['x-pase'])) return true;
  if (String(process.env.EXIGIR_PASE_API || '').trim() !== '1') {
    console.log('SIN PASE (transición):', req && req.url);
    return true;
  }
  res.status(401).json({ error: 'no autorizado' });
  return false;
}

module.exports = { autorizar, paseValido, firmar };
