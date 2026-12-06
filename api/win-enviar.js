const { autorizar } = require('./_auth');
// Función serverless de Vercel: puente entre el panel y el bot de WhatsApp (que vive en
// Railway, no aquí -- ver /whatsapp-bot/README.md). El panel nunca habla directo con el bot
// porque así la clave del bot (WA_BOT_API_KEY) se queda solo en el servidor, sin exponerse en
// el navegador.
//
// Junta en un solo archivo los tres modos de mandar (antes eran 3 funciones serverless
// separadas: win-enviar-whatsapp.js, win-enviar-cola.js y win-enviar-multiple.js) porque el
// plan de Vercel que usa este proyecto tiene un límite de 12 funciones por despliegue, y entre
// todos los endpoints de Win ya se había pasado ese límite -- los despliegues quedaban en
// "Error" sin avisar claro por qué. Body: { modo, ...}, donde modo es uno de:
//   "directo"   (por defecto) -- un mensaje (+ imagen opcional) directo a un grupo/chat. La
//                imagen puede venir como base64 (fotos nuevas, comprimidas en el navegador) o
//                como imagenUrl (publicidades guardadas en Vercel Blob, en su calidad real --
//                ver api/win-imagen.js); si llegan las dos, gana imagenUrl.
//                { grupoId, texto, imagenBase64?, imagenUrl?, mediaType? }
//   "multiple"  -- varias fotos + un texto final (ej. "partidos del día").
//                { grupoId, imagenes: [{base64, mediaType}], texto }
//   (el modo "cola" -- envíos masivos espaciados -- se eliminó: causaba bloqueos del WhatsApp)
//
// Variables de entorno necesarias en Vercel (Settings -> Environment Variables):
//   WA_BOT_URL      -- la URL pública que te dio Railway (sin "/" al final), ej:
//                      https://win-whatsapp-bot-production.up.railway.app
//   WA_BOT_API_KEY  -- la misma API_KEY que configuraste en Railway para el bot.

module.exports = async function handler(req, res) {
  if (!autorizar(req, res)) return; // candado: ver api/_auth.js
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Método no permitido.' });
    return;
  }

  // Escudo de un equipo (para los flyers): se busca y se descarga aquí en el servidor para que el navegador no tenga problemas de permisos (CORS).
  if (req.body && req.body.modo === 'escudo') {
    try {
      const nombre = String(req.body.nombre || '').slice(0, 80);
      if (!nombre) { res.status(400).json({ error: 'Falta el nombre.' }); return; }
      const r = await fetch('https://www.thesportsdb.com/api/v1/json/3/searchteams.php?t=' + encodeURIComponent(nombre));
      const j = await r.json().catch(() => ({}));
      const eq = j && j.teams && j.teams[0];
      const url = eq && (eq.strBadge || eq.strTeamBadge);
      if (!url) { res.status(200).json({ dataUrl: '' }); return; }
      const img = await fetch(url + '/small');
      if (!img.ok) { res.status(200).json({ dataUrl: '' }); return; }
      const buf = Buffer.from(await img.arrayBuffer());
      res.status(200).json({ dataUrl: 'data:' + (img.headers.get('content-type') || 'image/png') + ';base64,' + buf.toString('base64') });
    } catch (e) { res.status(200).json({ dataUrl: '' }); }
    return;
  }

  // Aviso corto al Telegram del jefe (lo usa el panel cuando algo falla). Sin bot de WhatsApp de por medio.
  if (req.body && req.body.modo === 'aviso') {
    const token = String(process.env.TELEGRAM_BOT_TOKEN || '').trim(), chatId = String(process.env.TELEGRAM_CHAT_ID || '').trim();
    const texto = String(req.body.texto || '').slice(0, 1500);
    if (!token || !chatId || !texto) { res.status(400).json({ ok: false, error: 'Falta el texto o TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID en Vercel.' }); return; }
    try {
      const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: chatId, text: texto }) });
      const j = await r.json().catch(() => ({}));
      res.status(j.ok ? 200 : 502).json({ ok: !!j.ok });
    } catch (e) { res.status(502).json({ ok: false, error: e.message }); }
    return;
  }

  // Google Authenticator (dic-2026): candado de Clientes y Agencias. La clave vive solo en Vercel (TOTP_SECRET).
  if ((req.body || {}).modo === 'totp_verificar') {
    const secreto = String(process.env.TOTP_SECRET || '').trim();
    if (!secreto) { res.status(500).json({ error: 'Falta TOTP_SECRET en Vercel.' }); return; }
    const codigo = String((req.body || {}).codigo || '').replace(/\D/g, '');
    const ok = codigo.length === 6 && [-1, 0, 1].some((d) => totp(secreto, Math.floor(Date.now() / 30000) + d) === codigo);
    if (!ok) await new Promise((r) => setTimeout(r, 1200)); // frena a quien intente adivinar
    res.status(ok ? 200 : 401).json(ok ? { ok: true } : { error: 'Código incorrecto. Mira el número nuevo en Google Authenticator.' });
    return;
  }

  const botUrl = process.env.WA_BOT_URL;
  const botKey = process.env.WA_BOT_API_KEY;
  if (!botUrl || !botKey) {
    res.status(500).json({ error: 'Falta configurar WA_BOT_URL y/o WA_BOT_API_KEY en Vercel.' });
    return;
  }

  const body = req.body || {};
  const modo = body.modo || 'directo';
  const base = botUrl.replace(/\/$/, '');

  try {
    if (modo === 'vip_desactivar') {
      const botRes = await fetch(`${base}/vip/desactivar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': botKey },
        body: JSON.stringify({ id: String(body.id || '') })
      });
      const data = await botRes.json().catch(() => ({}));
      if (!botRes.ok) {
        res.status(502).json({ error: data.error || 'El bot no pudo desactivar al miembro.' });
        return;
      }
      res.status(200).json(data);
      return;
    }

    if (modo === 'vip_mover_info') {
      const botRes = await fetch(`${base}/vip/grupo-info`, { headers: { 'x-api-key': botKey } });
      const data = await botRes.json().catch(() => ({}));
      if (!botRes.ok) { res.status(502).json({ error: data.error || 'El bot no pudo leer el grupo VIP.' }); return; }
      res.status(200).json(data);
      return;
    }

    if (modo === 'vip_mover_activos') {
      const botRes = await fetch(`${base}/vip/mover-activos`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': botKey }, body: '{}' });
      const data = await botRes.json().catch(() => ({}));
      if (!botRes.ok) { res.status(502).json({ error: data.error || 'El bot no pudo empezar.' }); return; }
      res.status(200).json(data);
      return;
    }

    if (modo === 'vip_sacar_inactivos') {
      const botRes = await fetch(`${base}/vip/sacar-inactivos`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': botKey }, body: '{}' });
      const data = await botRes.json().catch(() => ({}));
      if (!botRes.ok) { res.status(502).json({ error: data.error || 'El bot no pudo empezar a sacar a los inactivos.' }); return; }
      res.status(200).json(data);
      return;
    }

    if (modo === 'grupo_crear') {
      const botRes = await fetch(`${base}/grupo/crear`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': botKey },
        body: JSON.stringify({ nombre: String(body.nombre || ''), descripcion: String(body.descripcion || ''), tipo: body.tipo === 'grupo' ? 'grupo' : 'canal' })
      });
      const data = await botRes.json().catch(() => ({}));
      if (!botRes.ok) { res.status(502).json({ error: data.error || 'El bot no pudo crear el grupo.' }); return; }
      res.status(200).json(data);
      return;
    }

    // Clientes: link para conectar su Telegram y difusión masiva por Telegram (la manda el bot de Railway).
    // Cuenta de Telegram PAYWIN (cuenta normal para la difusión a los que no tienen el bot)
    if (['tgcuenta_estado', 'tgcuenta_codigo', 'tgcuenta_entrar', 'tgcuenta_salir'].includes(modo)) {
      const accion = modo.slice('tgcuenta_'.length);
      const { modo: _m, ...resto } = body;
      const botRes = await fetch(`${base}/tgcuenta/${accion}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': botKey }, body: JSON.stringify(resto) });
      const data = await botRes.json().catch(() => ({}));
      if (!botRes.ok) { res.status(botRes.status === 400 ? 400 : 502).json({ error: data.error || 'El bot no respondió (¿ya se actualizó en Railway?).' }); return; }
      res.status(200).json(data);
      return;
    }
    if (modo === 'clientes_info') {
      const botRes = await fetch(`${base}/clientes/info`, { headers: { 'x-api-key': botKey } });
      const data = await botRes.json().catch(() => ({}));
      if (!botRes.ok) { res.status(502).json({ error: data.error || 'El bot no respondió (¿ya se actualizó en Railway?).' }); return; }
      res.status(200).json(data);
      return;
    }
    if (modo === 'cuadre_captura') { // Cuadre → Subir capturas: el bot las lee y registra (respuestas por Telegram)
      const botRes = await fetch(`${base}/cuadre/captura`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': botKey }, body: JSON.stringify({ imagen: String(body.imagen || ''), texto: String(body.texto || '') }) });
      const data = await botRes.json().catch(() => ({}));
      if (!botRes.ok) { res.status(502).json({ error: data.error || 'El bot no recibió la captura.' }); return; }
      res.status(200).json(data);
      return;
    }

    if (modo === 'clientes_difusion') {
      const botRes = await fetch(`${base}/clientes/difusion`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': botKey },
        body: JSON.stringify({ texto: String(body.texto || ''), imagen: body.imagen || null, ids: Array.isArray(body.ids) ? body.ids : [], destinos: Array.isArray(body.destinos) ? body.destinos : undefined, titulo: String(body.titulo || '') })
      });
      const data = await botRes.json().catch(() => ({}));
      if (!botRes.ok) { res.status(502).json({ error: data.error || 'El bot no pudo empezar la difusión.' }); return; }
      res.status(200).json(data);
      return;
    }

    // Lista de grupos donde está el número de Win (para enlazar la comunidad de anuncios de STAKES).
    if (modo === 'grupos') {
      const botRes = await fetch(`${base}/grupos?json=1`, { headers: { 'x-api-key': botKey } });
      const t = await botRes.text();
      if (!botRes.ok) { res.status(502).json({ error: t.slice(0, 200) || 'El bot no respondió.' }); return; }
      let grupos = [];
      try { grupos = JSON.parse(t).grupos || []; }
      catch (e) { // bot sin actualizar: devuelve la página HTML; se sacan nombre e id de ahí
        const re = /<strong>([\s\S]*?)<\/strong><br>\s*<code[^>]*>([^<]+)<\/code>/g; let m;
        while ((m = re.exec(t))) grupos.push({ id: m[2].trim(), nombre: m[1].trim() });
      }
      res.status(200).json({ grupos });
      return;
    }

    if (modo === 'regalito_url') {
      res.status(200).json({ url: `${base}/regalito` });
      return;
    }

    if (modo === 'regalito_publicar') {
      const botRes = await fetch(`${base}/regalito/publicar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': botKey },
        body: JSON.stringify({ link: String(body.link || '') })
      });
      const data = await botRes.json().catch(() => ({}));
      if (!botRes.ok) {
        res.status(502).json({ error: data.error || 'El bot no pudo publicar el regalito.' });
        return;
      }
      res.status(200).json(data);
      return;
    }

    if (modo === 'canal_publicar' || modo === 'canal_vaciar' || modo === 'canal_estado') {
      const ruta = modo === 'canal_publicar' ? '/canal/publicar' : modo === 'canal_vaciar' ? '/canal/vaciar' : '/canal/estado';
      const botRes = await fetch(`${base}${ruta}`, {
        method: modo === 'canal_estado' ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': botKey },
        ...(modo === 'canal_estado' ? {} : { body: JSON.stringify({ clave: body.clave === 'regalito' ? 'regalito' : 'stake', texto: body.texto, imagenes: body.imagenes, titulo: body.titulo, conservar: body.conservar }) })
      });
      const data = await botRes.json().catch(() => ({}));
      if (!botRes.ok) { res.status(502).json({ error: data.error || 'El bot no pudo completar la acción del canal.' }); return; }
      res.status(200).json(data);
      return;
    }

    if (modo === 'vip_url') {
      res.status(200).json({ url: `${base}/vip` });
      return;
    }

    if (modo === 'stake_url') {
      res.status(200).json({ url: `${base}/stake` });
      return;
    }

    if (modo === 'revisar') {
      const { numeros, grupoIds } = body;
      if (!Array.isArray(numeros) || !Array.isArray(grupoIds) || !grupoIds.length) {
        res.status(400).json({ error: 'Faltan los números o los grupos.' });
        return;
      }
      const botRes = await fetch(`${base}/revisar-miembros`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': botKey },
        body: JSON.stringify({ numeros, grupoIds })
      });
      const data = await botRes.json().catch(() => ({}));
      if (!botRes.ok) {
        res.status(502).json({ error: data.error || 'El bot no pudo revisar los grupos.' });
        return;
      }
      res.status(200).json(data);
      return;
    }

    if (modo === 'sacar') {
      const { numero, grupoIds } = body;
      if (!numero || !Array.isArray(grupoIds) || !grupoIds.length) {
        res.status(400).json({ error: 'Falta el número o los grupos.' });
        return;
      }
      const botRes = await fetch(`${base}/sacar-del-grupo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': botKey },
        body: JSON.stringify({ numero, grupoIds })
      });
      const data = await botRes.json().catch(() => ({}));
      if (!botRes.ok) {
        res.status(502).json({ error: data.error || 'El bot no pudo sacar a la persona del grupo.' });
        return;
      }
      res.status(200).json(data);
      return;
    }

    if (modo === 'multiple') {
      const { grupoId, imagenes, texto } = body;
      if (!grupoId || !Array.isArray(imagenes) || !imagenes.length) {
        res.status(400).json({ error: 'Falta grupoId o las imágenes.' });
        return;
      }
      const botRes = await fetch(`${base}/enviar-multiple`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': botKey },
        body: JSON.stringify({ grupoId, imagenes, texto })
      });
      const data = await botRes.json().catch(() => ({}));
      if (!botRes.ok) {
        res.status(502).json({ error: data.error || 'El bot de WhatsApp no pudo mandar el paquete de fotos.' });
        return;
      }
      res.status(200).json(data);
      return;
    }

    // modo "directo" (por defecto)
    const { grupoId, texto, imagenBase64, imagenUrl, mediaType, banner, tipo } = body;
    if (!grupoId || !texto) {
      res.status(400).json({ error: 'Falta grupoId o texto.' });
      return;
    }
    const botRes = await fetch(`${base}/enviar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': botKey },
      body: JSON.stringify({ grupoId, texto, imagenBase64, imagenUrl, mediaType, banner: false /* 6-dic-2026: sin banner APUESTA GRATIS */, tipo: tipo || '' })
    });
    const data = await botRes.json().catch(() => ({}));
    if (!botRes.ok) {
      res.status(502).json({ error: data.error || 'El bot de WhatsApp no pudo mandar el mensaje.' });
      return;
    }
    res.status(200).json({ ok: true });
  } catch (e) {
    console.error('Error hablando con el bot de WhatsApp:', e);
    res.status(500).json({ error: 'No se pudo conectar con el bot de WhatsApp.' });
  }
};

// Código de 6 números de Google Authenticator (TOTP estándar: SHA-1, 30 segundos)
function totp(base32, contador) {
  const alf = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of base32.replace(/=+$/, '').toUpperCase()) { const v = alf.indexOf(ch); if (v >= 0) bits += v.toString(2).padStart(5, '0'); }
  const clave = Buffer.from((bits.match(/.{8}/g) || []).map((b) => parseInt(b, 2)));
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(contador));
  const h = require('crypto').createHmac('sha1', clave).update(buf).digest();
  const o = h[h.length - 1] & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1000000)).padStart(6, '0');
}
