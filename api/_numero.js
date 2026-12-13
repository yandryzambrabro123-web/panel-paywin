// Número de WhatsApp "activo" de la agencia: el que va en los textos (CTA), flyers y mensajes.
// Se cambia desde el panel (Win > Números) y vive en la hoja "WinNumeros" (una fila con estado "activo").
// Si la hoja no se puede leer se usa el ÚLTIMO número leído; si nunca se pudo leer o no hay ninguno activo, el texto NO se toca
// (así nunca se mete un número viejo o bloqueado por error). El bot vuelve a corregir todo justo antes de mandar.
const SHEETS_API_URL = 'https://script.google.com/macros/s/AKfycbx63BsywQP0fTOhbzMCcoJ5jDjp1lgsaGjLMkGI47SVAfemVMuMnggWd_k-ubqzmBEMlA/exec';
const NUMERO_POR_DEFECTO = ''; // 13 dic 2026: sin respaldo (el 0963966434 es el personal de Yandry)

let cache = { at: 0, valor: '' };
// La hoja guarda el número como cifra y se come el 0 inicial (0981234567 -> 981234567): se le vuelve a poner.
const normTel = (t) => { let d = String(t || '').replace(/\D/g, '').replace(/^593/, '0'); if (/^9\d{8}$/.test(d)) d = '0' + d; return d; };
async function numeroVigente() {
  if (Date.now() - cache.at < 20000) return cache.valor;
  try {
    const r = await fetch(`${SHEETS_API_URL}?sheet=WinNumeros&_=${Date.now()}&t=${encodeURIComponent(process.env.SHEETS_TOKEN || '')}`);
    const j = await r.json();
    if (Array.isArray(j.data)) {
      const f = j.data.find((x) => String(x.estado) === 'activo' && /^09\d{8}$/.test(normTel(x.numero)));
      cache = { at: Date.now(), valor: f ? normTel(f.numero) : '' };
    }
  } catch (e) { /* se queda con el último conocido */ }
  return cache.valor;
}

// Cambia cualquier otro celular ecuatoriano que aparezca en un texto por el número activo.
function corregirTelefono(t, vigente) {
  const v = String(vigente || '');
  if (!/^09\d{8}$/.test(v)) return String(t || ''); // sin número activo conocido: no se toca
  return String(t || '').replace(/(?:\+?593[\s-]?|0)9(?:[\s-]?\d){8}/g, (m) => {
    const d = m.replace(/\D/g, '').replace(/^593/, '0');
    return d === v ? m : v;
  });
}

module.exports = { numeroVigente, corregirTelefono, NUMERO_POR_DEFECTO };
