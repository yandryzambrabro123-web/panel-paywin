// Cuenta de Telegram PAYWIN (dic-2026): una cuenta NORMAL de Telegram (no el bot) conectada al panel.
//
// Para qué: el bot solo puede escribirle a quien lo abrió. La cuenta normal sí puede escribirle a
// cualquier cliente por su NÚMERO (como cuando guardas un contacto y le escribes). La difusión masiva
// usa el bot para los que ya lo tienen y esta cuenta para todos los demás.
// Cuando un cliente le RESPONDE a la cuenta, se marca solo en el panel (Clientes → "Respondió").
//
// Conexión (una sola vez, desde el panel → Clientes → "Cuenta de Telegram"):
//   1. api_id y api_hash (de my.telegram.org) + número de la cuenta.
//   2. Llega un código a esa cuenta → se escribe en el panel (y la clave de 2 pasos si tiene).
// La sesión se guarda CIFRADA en la hoja "TgCuenta" (con la API_KEY del servidor): si Railway se
// reinicia, se vuelve a conectar sola.
//
// Cuidado con el spam: se manda despacio (15 a 30 s entre cada mensaje). Si Telegram frena la
// cuenta, se dejan de mandar mensajes por la cuenta y te llega el aviso.

const crypto = require('crypto');
const { TelegramClient, Api } = require('telegram');
const { StringSession } = require('telegram/sessions');
const { NewMessage } = require('telegram/events');
const { CustomFile } = require('telegram/client/uploads');

let H = null;
const HOJA = 'TgCuenta';
const HOJA_CLIENTES = 'Clientes';

let client = null;        // cliente conectado y con sesión iniciada
let yo = null;            // { id, nombre, usuario, telefono }
let cred = null;          // { apiId, apiHash, session }
let pendiente = null;     // login en curso: { client, apiId, apiHash, telefono, phoneCodeHash }
let frenada = '';         // si Telegram frenó la cuenta (PEER_FLOOD), el motivo
let motivo = '';          // por qué no está conectada (se muestra en el panel)
let arrancando = false, intentos = 0, avisoCaida = false;

// ---- cifrado de la sesión (la hoja se puede leer desde afuera: nunca se guarda en claro) ----
const clave = () => crypto.createHash('sha256').update('tgcuenta|' + String(process.env.API_KEY || '')).digest();
function cifrar(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', clave(), iv);
  const datos = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), datos].map((b) => b.toString('base64')).join('.');
}
function descifrar(txt) {
  const [iv, tag, datos] = String(txt || '').split('.').map((s) => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', clave(), iv);
  d.setAuthTag(tag);
  return JSON.parse(Buffer.concat([d.update(datos), d.final()]).toString('utf8'));
}

async function guardarSesion(datos) {
  await H.cambiarHoja(HOJA, () => datos ? [{ id: 'cuenta', datos: cifrar(datos), updatedAt: new Date().toISOString() }] : []);
}

const ultimos9 = (s) => String(s || '').replace(/\D/g, '').slice(-9);
// "0991234567" / "593991234567" / "+593 99..." -> "+593991234567"
function telInternacional(s) {
  let d = String(s || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.length === 10 && d.startsWith('0')) d = '593' + d.slice(1);
  else if (d.length === 9 && d.startsWith('9')) d = '593' + d;
  return '+' + d;
}
// *negrita* (como en WhatsApp) -> <b>negrita</b>
const aHtml = (t) => H.esc(t).replace(/\*([^*\n]+)\*/g, '<b>$1</b>').replace(/_([^_\n]+)_/g, '<i>$1</i>');

function nuevoCliente(apiId, apiHash, session) {
  return new TelegramClient(new StringSession(session || ''), Number(apiId), String(apiHash), { connectionRetries: 5, deviceModel: 'Panel PAYWIN', appVersion: '1.0', systemVersion: 'Servidor' });
}

async function quienSoy(c) {
  const me = await c.getMe();
  return { id: String(me.id), nombre: `${me.firstName || ''} ${me.lastName || ''}`.trim(), usuario: me.username || '', telefono: me.phone ? '+' + me.phone : '' };
}

// ---- respuestas de clientes: se marcan solas en el panel ----
const yaMarcados = new Map(); // userId -> hora (para no escribir la hoja en cada mensaje)
function escucharRespuestas(c) {
  c.addEventHandler(async (ev) => {
    try {
      const m = ev.message;
      if (!m || m.out || !ev.isPrivate) return;
      const uid = String(m.senderId || '');
      if (!uid || Date.now() - (yaMarcados.get(uid) || 0) < 6 * 3600e3) return;
      yaMarcados.set(uid, Date.now());
      const s = await m.getSender().catch(() => null);
      if (s && s.bot) return;
      const tel = s && s.phone ? '+' + s.phone : '';
      const ahora = new Date().toISOString();
      let nombre = '', nuevo = false;
      await H.cambiarHoja(HOJA_CLIENTES, (filas) => {
        let i = filas.findIndex((f) => String(f.tgUserId || '') === uid || String(f.telegramId || '') === uid);
        if (i < 0 && tel) i = filas.findIndex((f) => ultimos9(f.telefono) && ultimos9(f.telefono) === ultimos9(tel));
        if (i >= 0) {
          const copia = filas.slice();
          nombre = filas[i].nombre || '';
          copia[i] = { ...filas[i], tgUserId: uid, tgEstado: 'cuenta', respondio: ahora, telegramUser: filas[i].telegramUser || (s && s.username) || '', updatedAt: ahora };
          return copia;
        }
        // alguien que no está en Clientes le escribió a la cuenta: se agrega para no perderlo
        nuevo = true;
        nombre = s ? `${s.firstName || ''} ${s.lastName || ''}`.trim() : '';
        return [...filas, { id: H.nuevoId(), nombre, telefono: tel ? '0' + tel.replace(/\D/g, '').slice(3) : '', cedula: '', ciudad: '', telegramId: '', telegramUser: (s && s.username) || '', tgUserId: uid, tgEstado: 'cuenta', respondio: ahora, montoMax: 0, ultimaRecarga: '', notas: 'Le escribió a la cuenta de Telegram PAYWIN', origen: 'telegram', createdAt: ahora, updatedAt: ahora }];
      });
      // dic-2026: sin aviso por el bot (la respuesta te llega en la app de esa cuenta y queda marcada en el panel)
    } catch (e) { console.error('Respuesta cuenta TG:', e.message); }
  }, new NewMessage({ incoming: true }));
}

// Al reiniciar el servidor (cada actualización) se vuelve a conectar sola con la sesión guardada. Si falla por algo
// pasajero (no se pudo leer la hoja, sin internet), reintenta cada 30 s. Si Telegram cerró la sesión, te avisa una vez.
async function arrancar() {
  if (client || arrancando) return;
  arrancando = true;
  let reintentar = false;
  try {
    const filas = await H.leerHoja(HOJA);
    const f = filas.find((x) => x.id === 'cuenta');
    if (!f || !f.datos) { motivo = ''; return; }
    cred = descifrar(f.datos);
    const c = nuevoCliente(cred.apiId, cred.apiHash, cred.session);
    await c.connect();
    if (!(await c.checkAuthorization())) {
      await c.disconnect().catch(() => {});
      cred = null;
      motivo = 'Telegram cerró la sesión de la cuenta (se cerró desde el celular o en "Dispositivos"). Vuelve a conectarla.';
      console.error('Cuenta TG:', motivo);
      if (!avisoCaida) { avisoCaida = true; H.tg('sendMessage', { chat_id: H.TG_ADMIN(), text: '⚠️ La cuenta de Telegram PAYWIN se desconectó: Telegram cerró su sesión. Para las difusiones, conéctala otra vez: panel → Clientes → 👤 Cuenta de Telegram.' }).catch(() => {}); }
      return;
    }
    client = c; yo = await quienSoy(c); motivo = ''; intentos = 0; avisoCaida = false;
    escucharRespuestas(c);
    console.log('Cuenta de Telegram PAYWIN conectada:', yo.nombre, yo.telefono);
  } catch (e) {
    const m = String(e.errorMessage || e.message || e);
    console.error('Cuenta TG no arrancó:', m);
    if (/AUTH_KEY_(DUPLICATED|UNREGISTERED)|SESSION_REVOKED|USER_DEACTIVATED/i.test(m)) {
      cred = null;
      motivo = 'Telegram cerró la sesión de la cuenta. Vuelve a conectarla.';
      if (!avisoCaida) { avisoCaida = true; H.tg('sendMessage', { chat_id: H.TG_ADMIN(), text: '⚠️ La cuenta de Telegram PAYWIN se desconectó (Telegram cerró la sesión). Conéctala otra vez: panel → Clientes → 👤 Cuenta de Telegram.' }).catch(() => {}); }
    } else { motivo = 'Reconectando la cuenta... (' + m.slice(0, 80) + ')'; reintentar = true; }
  } finally {
    arrancando = false;
    if (reintentar && ++intentos <= 20) setTimeout(arrancar, 30000);
  }
}

// ---- envío por la cuenta ----
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
async function buscarPorTelefono(telefono, nombre) {
  const r = await client.invoke(new Api.contacts.ImportContacts({
    contacts: [new Api.InputPhoneContact({ clientId: BigInt(Math.floor(Math.random() * 1e12)), phone: telInternacional(telefono), firstName: String(nombre || 'Cliente').slice(0, 60), lastName: 'PAYWIN' })]
  }));
  return (r.users && r.users[0]) || null;
}

// Busca a TODOS de una sola vez (un pedido a Telegram por cada 40 números, en vez de uno por cliente): así Telegram no
// nos hace esperar minutos entre mensaje y mensaje. Pone tgUserId a los que tienen Telegram y marca resuelto a todos.
async function resolverLote(destinos) {
  if (!client) return;
  const faltan = destinos.filter((d) => d.telefono); // también los que ya tienen tgUserId: así Telegram nos da su acceso en esta sesión
  for (let i = 0; i < faltan.length; i += 40) {
    const grupo = faltan.slice(i, i + 40);
    const ids = grupo.map(() => BigInt(Math.floor(Math.random() * 1e12)));
    let r = null;
    for (let intento = 0; intento < 2 && !r; intento++) {
      try {
        r = await client.invoke(new Api.contacts.ImportContacts({ contacts: grupo.map((d, k) => new Api.InputPhoneContact({ clientId: ids[k], phone: telInternacional(d.telefono), firstName: String(d.nombre || 'Cliente').slice(0, 60), lastName: 'PAYWIN' })) }));
      } catch (e) {
        if (e.seconds && e.seconds <= 120 && intento === 0) await dormir((e.seconds + 2) * 1000);
        else { console.error('Buscar en lote:', e.errorMessage || e.message); break; }
      }
    }
    if (!r) continue; // esos se buscan uno por uno al mandar, como antes
    const porCliente = new Map((r.imported || []).map((x) => [String(x.clientId), String(x.userId)]));
    grupo.forEach((d, k) => { const u = porCliente.get(String(ids[k])); if (u) d.tgUserId = u; d.resuelto = true; });
  }
}

// Muchos clientes no dejan que los encuentren por su número (privacidad de Telegram), pero SÍ los conocemos: entraron al
// canal de stake o al grupo VIP con su cuenta. La cuenta PAYWIN "aprende" a esas personas leyendo los miembros de los
// grupos y canales donde ella está (si es administradora de los canales, ve a todos). Se hace una vez por difusión.
let calentadoEn = 0;
async function calentar() {
  if (!client || Date.now() - calentadoEn < 10 * 60 * 1000) return;
  calentadoEn = Date.now();
  try {
    const dialogos = await client.getDialogs({ limit: 300 });
    for (const d of dialogos) {
      if (!d.isGroup && !d.isChannel) continue;
      await client.getParticipants(d.entity, { limit: 5000 }).catch(() => {}); // si no es admin del canal, Telegram no deja: se salta
    }
  } catch (e) { console.error('Cuenta TG calentar:', e.message); }
}

// Manda a un cliente. Devuelve { ok:true, userId } | { ok:false, motivo:'notg'|'frenada'|'error', error }
let mediaReusable = null;
async function enviarA(dest, { texto, imagen }) {
  if (!client) return { ok: false, motivo: 'sincuenta' };
  if (frenada) return { ok: false, motivo: 'frenada', error: frenada };
  try {
    let user = null;
    if (dest.tgUserId) user = await client.getInputEntity(Number(dest.tgUserId)).catch(() => null);
    // por su usuario (@) o por su id de Telegram (el que usó para entrar al canal / VIP): sirve aunque oculte su número
    if (!user && dest.tgUsuario) user = await client.getInputEntity(String(dest.tgUsuario).replace(/^@/, '')).catch(() => null);
    if (!user && dest.tgIdConocido) user = await client.getInputEntity(Number(dest.tgIdConocido)).catch(() => null);
    if (!user) {
      if (!dest.telefono || (dest.resuelto && !dest.tgUserId)) return { ok: false, motivo: 'notg' }; // ya se buscó en lote y no tiene Telegram
      const u = await buscarPorTelefono(dest.telefono, dest.nombre);
      if (!u) return { ok: false, motivo: 'notg' };
      user = u;
    }
    const caption = aHtml(texto || '');
    if (imagen && (imagen.base64 || imagen.url)) {
      let file = mediaReusable;
      if (!file) {
        if (imagen.url) file = imagen.url;
        else { const buf = Buffer.from(imagen.base64, 'base64'); file = new CustomFile('promo.jpg', buf.length, '', buf); }
      }
      const msg = await client.sendFile(user, { file, caption: caption.slice(0, 1024), parseMode: 'html' });
      if (!mediaReusable && msg && msg.media && msg.media.photo) mediaReusable = msg.media.photo;
      if (caption.length > 1024) await client.sendMessage(user, { message: caption, parseMode: 'html' });
    } else {
      await client.sendMessage(user, { message: caption, parseMode: 'html', linkPreview: false });
    }
    return { ok: true, userId: String(user.id || user.userId || '') };
  } catch (e) {
    const msg = String(e.errorMessage || e.message || e);
    if (/PEER_FLOOD|USER_RESTRICTED/i.test(msg)) { frenada = 'Telegram frenó la cuenta por mandar a muchos que no la tienen guardada (PEER_FLOOD). Espera 1 o 2 días antes de otra difusión.'; return { ok: false, motivo: 'frenada', error: frenada }; }
    if (e.seconds && e.seconds <= 300) { await dormir((e.seconds + 2) * 1000); return enviarA(dest, { texto, imagen }); }
    if (e.seconds) { frenada = `Telegram pidió esperar ${Math.round(e.seconds / 60)} minutos.`; return { ok: false, motivo: 'frenada', error: frenada }; }
    if (/PRIVACY|USER_IS_BLOCKED|INPUT_USER_DEACTIVATED|PHONE_NOT_OCCUPIED/i.test(msg)) return { ok: false, motivo: 'notg', error: msg };
    return { ok: false, motivo: 'error', error: msg };
  }
}
function empezarDifusion() { mediaReusable = null; }
const pausaCuenta = () => dormir(2500 + Math.floor(Math.random() * 2500)); // 2,5 a 5 s (ya no se busca uno por uno)

function estado() {
  return { conectada: !!client, cuenta: yo, esperandoCodigo: !!pendiente, frenada, motivo: client ? '' : motivo };
}

function montar(app, helpers, { requireApiKey }) {
  H = helpers;
  setTimeout(arrancar, 15000); // espera a que se apague el servidor anterior (dos conexiones con la misma sesión la pueden cerrar)
  // al apagarse (cada actualización), suelta la conexión limpia para que el servidor nuevo entre sin problema
  process.once('SIGTERM', () => { const fin = () => process.exit(0); if (client) client.disconnect().catch(() => {}).finally(() => setTimeout(fin, 500)); else fin(); setTimeout(fin, 3000); });

  app.post('/tgcuenta/estado', requireApiKey, (req, res) => { if (!client && !pendiente) arrancar(); res.json({ ok: true, ...estado() }); });

  // Paso 1: api_id + api_hash + número -> Telegram manda el código a esa cuenta
  app.post('/tgcuenta/codigo', requireApiKey, async (req, res) => {
    const b = req.body || {};
    const apiId = Number(String(b.apiId || '').trim()), apiHash = String(b.apiHash || '').trim(), telefono = telInternacional(b.telefono);
    if (!apiId || !/^[0-9a-f]{32}$/i.test(apiHash)) return res.status(400).json({ error: 'Revisa el api_id (solo números) y el api_hash (32 letras y números).' });
    if (telefono.length < 10) return res.status(400).json({ error: 'Pon el número de la cuenta de Telegram.' });
    try {
      if (pendiente && pendiente.client) await pendiente.client.disconnect().catch(() => {});
      const c = nuevoCliente(apiId, apiHash, '');
      await c.connect();
      const r = await c.sendCode({ apiId, apiHash }, telefono);
      pendiente = { client: c, apiId, apiHash, telefono, phoneCodeHash: r.phoneCodeHash };
      res.json({ ok: true, porApp: r.isCodeViaApp });
    } catch (e) { res.status(400).json({ error: 'Telegram no mandó el código: ' + (e.errorMessage || e.message) }); }
  });

  // Paso 2: el código (y la clave de 2 pasos si la cuenta la tiene)
  app.post('/tgcuenta/entrar', requireApiKey, async (req, res) => {
    const b = req.body || {};
    if (!pendiente) return res.status(400).json({ error: 'Primero pide el código.' });
    const { client: c, apiId, apiHash, telefono, phoneCodeHash } = pendiente;
    try {
      try {
        await c.invoke(new Api.auth.SignIn({ phoneNumber: telefono, phoneCodeHash, phoneCode: String(b.codigo || '').replace(/\D/g, '') }));
      } catch (e) {
        if (!/SESSION_PASSWORD_NEEDED/.test(String(e.errorMessage || e.message))) throw e;
        if (!b.clave) return res.status(200).json({ ok: false, necesitaClave: true });
        await c.signInWithPassword({ apiId, apiHash }, { password: async () => String(b.clave), onError: async () => true });
      }
      if (client && client !== c) await client.disconnect().catch(() => {});
      cred = { apiId, apiHash, session: c.session.save() };
      await guardarSesion(cred);
      client = c; pendiente = null; frenada = ''; motivo = ''; avisoCaida = false; yo = await quienSoy(c);
      escucharRespuestas(c);
      res.json({ ok: true, ...estado() });
    } catch (e) {
      const m = String(e.errorMessage || e.message);
      res.status(400).json({ error: /PHONE_CODE_INVALID/.test(m) ? 'El código no es correcto.' : /PHONE_CODE_EXPIRED/.test(m) ? 'El código venció. Pide uno nuevo.' : /PASSWORD_HASH_INVALID|AUTH_USER_CANCEL/.test(m) ? 'La clave de 2 pasos no es correcta.' : 'No se pudo entrar: ' + m });
    }
  });

  app.post('/tgcuenta/salir', requireApiKey, async (req, res) => {
    try {
      if (client) { await client.invoke(new Api.auth.LogOut()).catch(() => {}); await client.disconnect().catch(() => {}); }
      client = null; yo = null; cred = null; frenada = '';
      await guardarSesion(null);
      res.json({ ok: true, ...estado() });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
}

module.exports = { montar, enviarA, resolverLote, calentar, empezarDifusion, pausaCuenta, estado, telInternacional };
