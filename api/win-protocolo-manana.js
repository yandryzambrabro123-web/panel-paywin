const { autorizar } = require('./_auth');
// Función serverless de Vercel: manda sola, sin que nadie tenga que abrir el panel, la
// secuencia fija de la mañana a las comunidades gratis (y el "buenos días" también al VIP).
//
// La dispara Vercel Cron todos los días a las 8am de Ecuador (ver vercel.json en la raíz --
// "0 13 * * *" porque Ecuador siempre es UTC-5, sin horario de verano). También se puede
// disparar a mano antes de esa hora desde Win, con los tools "mandar_protocolo_manana" (todo
// lo que falte) y "mandar_paso_protocolo_manana" (una sola pieza) -- ver api/win-chat.js e
// index.html.
//
// El control de qué ya se mandó hoy es POR PASO, no por el día completo: si a las 7am pides
// nada más la de "buenos días", a las 8am el cron manda el resto (recargas y retiros,
// beneficios, apuesta gratis) pero NO repite buenos días. Si no pides nada a mano, el cron
// manda las 4. Se guarda en la hoja "WinProtocoloManana" (fecha + lista de pasos ya mandados
// hoy, separados por coma) y se reinicia solo cuando cambia la fecha.
//
// Las imágenes y textos del protocolo viven en "Publicidades guardadas" (la hoja
// WinPlantillas de siempre -- lo mismo que usa Win para "manda la publicidad de..."), con
// estos nombres FIJOS. Así se pueden actualizar las imágenes (por ejemplo si cambia la de
// "beneficios recargar") desde el panel, sin tocar ningún código:
//   (6 dic 2026: ahora son 3 piezas con imagen y texto FIJOS en este archivo: buenos días,
//   recargas y retiros, sé agente -> Gratis 1, 2 y 3. Lo de abajo es cómo era antes.)
//   "protocolo buenos días"         -> Gratis 1, Gratis 2, Gratis 3 y VIP
//   "protocolo recargas y retiros"  -> Gratis 1, Gratis 2, Gratis 3
//   "protocolo beneficios recargar" -> Gratis 1, Gratis 2, Gratis 3
//   "protocolo apuesta gratis"      -> Gratis 1, Gratis 2, Gratis 3
// Si todavía falta guardar alguna de estas cuatro, ese paso se salta solo (no tumba el resto
// del protocolo) hasta que la guardes con ese nombre exacto.

const { numeroVigente, corregirTelefono } = require('./_numero');
// 13 dic 2026: el 0963966434 es el número PERSONAL de Yandry: NUNCA va en las publicaciones.
const NUMERO_PERSONAL = '0963966434';
const SHEETS_API_URL = 'https://script.google.com/macros/s/AKfycbx63BsywQP0fTOhbzMCcoJ5jDjp1lgsaGjLMkGI47SVAfemVMuMnggWd_k-ubqzmBEMlA/exec';
const TEMPLATES_SHEET = 'WinPlantillas';
const DEDUPE_SHEET = 'WinProtocoloManana';

// Mismos grupos/jids que WIN_GROUPS en index.html -- si esos cambian allá, hay que actualizar
// estos también (son solo 4, no vale la pena traerlos por red en cada corrida).
const GRATIS_JIDS = [
  '120363407344055933@g.us', // Gratis 1
  '120363429858156393@g.us', // Gratis 2
  '120363429029021293@g.us'  // Gratis 3
];
const VIP_JID = '120363411532196622@g.us';

// 6 dic 2026: protocolo nuevo de 3 piezas (artes negro y dorado). Ya no van VIP, beneficios/regalito ni apuesta gratis.
const PROTOCOLO_STEPS = [
  { nombre: 'protocolo buenos días', destinos: GRATIS_JIDS },
  { nombre: 'protocolo recargas y retiros', destinos: GRATIS_JIDS },
  { nombre: 'protocolo se agente', destinos: GRATIS_JIDS },
  { nombre: 'protocolo sorteo ecuazino', destinos: GRATIS_JIDS } // 13 dic 2026: MEGA SORTEO apertura ECUAZINO (hasta el 24-dic)
];

const norm = s => (s || '').toLowerCase().trim();

// Novedades para la Bandeja del panel: solo situaciones (no cada envío). Se guardan en la hoja
// "Novedades"; el panel las muestra y marca cuáles faltan por leer. Mejor esfuerzo: si falla, no
// tumba el envío.
async function agregarNovedad(tipo, titulo, detalle) {
  // Ya no hay Bandeja: solo las alertas (algo falló) se mandan al Telegram; lo rutinario no avisa.
  if (tipo !== 'alerta') return;
  try {
    const token = String(process.env.TELEGRAM_BOT_TOKEN || '').trim(), chatId = String(process.env.TELEGRAM_CHAT_ID || '').trim();
    if (!token || !chatId) return;
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: chatId, text: `⚠️ ${titulo}${detalle ? '\n' + detalle : ''}` }) });
  } catch (e) { console.error('No se pudo avisar por Telegram:', e.message); }
}


// Ecuador siempre es UTC-5, sin horario de verano -- no hace falta ninguna librería de zonas.
function ecuadorDateStr() {
  return new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

// Devuelve { date, sentSteps: Set<nombre normalizado> } -- si la fecha guardada no es hoy,
// sentSteps viene vacío (es un día nuevo, no se arrastra nada del día anterior).
// OJO: la hoja le pone formato de fecha (dd/mm/yyyy) a la columna "lastSentDate" y convierte
// "2026-11-02" en una fecha de verdad; al leerla ya no era igual a "hoy" y el protocolo se
// mandaba otra vez completo. Por eso la fecha se guarda como TEXTO con prefijo ("D:2026-11-02"),
// que la hoja no convierte.
const marcaDia = (d) => 'D:' + d;
function esHoy(valor, today) {
  const v = String(valor || '').trim();
  if (v === marcaDia(today)) return true;
  if (v.startsWith('D:')) return false;
  return v.slice(0, 10) === today; // formato viejo (por si quedó guardado así)
}

// Devuelve { sentSteps: Set<nombre normalizado> } -- si la fecha guardada no es hoy,
// sentSteps viene vacío (es un día nuevo). Si NO se puede leer la hoja, lanza error: es mejor
// no mandar que volver a mandar todo repetido.
async function getDedupeState(today) {
  let ultimo;
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(`${SHEETS_API_URL}?sheet=${DEDUPE_SHEET}&t=${encodeURIComponent(process.env.SHEETS_TOKEN || '')}`);
      const json = await res.json();
      if (!Array.isArray(json.data)) throw new Error('respuesta sin datos');
      const row = json.data[0];
      if (!row || !esHoy(row.lastSentDate, today)) return { sentSteps: new Set(), horas: {} };
      const list = String(row.sentSteps || '').split('|').map(norm).filter(Boolean);
      const horas = {};
      String(row.sentLog || '').split('|').forEach((x) => { const i = x.lastIndexOf('='); if (i > 0) horas[norm(x.slice(0, i))] = x.slice(i + 1); });
      return { sentSteps: new Set(list), horas };
    } catch (e) { ultimo = e; await new Promise((r) => setTimeout(r, 800)); }
  }
  throw new Error('No pude verificar qué se mandó hoy (' + (ultimo && ultimo.message) + '). No mando nada para no repetir.');
}

const horaEc = () => new Date(Date.now() - 5 * 3600e3).toISOString().slice(11, 16);
async function setDedupeState(today, sentStepsSet, horas) {
  await fetch(SHEETS_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      sheet: DEDUPE_SHEET,
      token: process.env.SHEETS_TOKEN || '',
      data: [{ id: 'estado', lastSentDate: marcaDia(today), sentSteps: Array.from(sentStepsSet).join('|'), sentLog: Object.entries(horas || {}).map(([k, v]) => k + '=' + v).join('|') }]
    })
  });
}

async function fetchTemplatesByName() {
  const res = await fetch(`${SHEETS_API_URL}?sheet=${TEMPLATES_SHEET}&t=${encodeURIComponent(process.env.SHEETS_TOKEN || '')}`);
  const json = await res.json();
  const rows = json.data || [];
  const map = new Map();
  rows.forEach(r => map.set(norm(r.nombre), r));
  return map;
}

async function enviarAlBot(botUrl, botKey, grupoId, texto, imagenBase64, imagenUrl, mediaType, sinSeparador) {
  const res = await fetch(`${botUrl.replace(/\/$/, '')}/enviar`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': botKey },
    body: JSON.stringify({ grupoId, texto, imagenBase64, imagenUrl, mediaType, sinSeparador: !!sinSeparador })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(data.error || 'El bot de WhatsApp no pudo mandar el mensaje.');
}

// 13 dic 2026: se quitó el link de Más Parley. Ahora el pie de TODAS las piezas lleva: canal de STAKES,
// el MEGA SORTEO de ECUAZINO (24-dic-2026) y el número en uso.
// >>> Cuando Yandry tenga el link de referidos de ECUAZINO, ponlo aquí y vuelve a subir: <<<
const SORTEO_LINK = 'https://ecuazino.com/register/PAYWIN?code=GANADOR&title=TORNEO&utm_source=Otros';
const lineaSorteo = () => `🎁 Regístrate y participa en el *SORTEO* 👉 ${SORTEO_LINK}`;
const lineaRegistro = () => SORTEO_LINK ? `🔗 Regístrate aquí 👉 ${SORTEO_LINK}` : '🔗 Link de registro 👉 *¡MUY PRONTO!* Quédate pendiente 👀';
// Pie corto al final de cada pieza: quita links viejos (Más Parley / stakes / sorteo) y vuelve a poner el pie nuevo.
function conPie(texto, numero) {
  // 17 dic 2026: pie = registro al SORTEO (Ecuazino) + canal de STAKES + número de ATC (el número en uso).
  let t = String(texto || '').split('\n').filter((l) => !/JoinPlatform|CZtEJjh9WWA3OFbEZgfUf4|SORTEO de \$150|ecuazino\.com\/register|Escríbenos|ATENCI[OÓ]N AL CLIENTE:|\bATC\b/i.test(l)).join('\n').trim();
  if (!t) return t;
  const pie = [];
  if (!/MEGA SORTEO/.test(t)) pie.push(lineaSorteo());
  pie.push(`📢 Canal de *STAKES* 👉 ${STAKES_LINK}`);
  const n = String(numero || '');
  if (/^09\d{8}$/.test(n) && n !== NUMERO_PERSONAL && !t.replace(/\D/g,'').includes(n.slice(-9))) pie.push(`📲 *ATC:* ${n}`);
  return `${t}\n\n${pie.join('\n')}`;
}

// Imágenes FIJAS de piezas del protocolo: si un paso está aquí, sale esta foto (el texto sigue siendo el de la publicidad guardada).
// "beneficios recargar" = la foto del Regalito del día (recarga mínima + stakes gratis + VIP), subida el 22 nov 2026.
const IMAGEN_FIJA = {
  'protocolo buenos días': 'https://panel-paywin.vercel.app/protocolo-buenos-dias.jpg',
  'protocolo recargas y retiros': 'https://panel-paywin.vercel.app/protocolo-recargas-retiros.jpg',
  'protocolo se agente': 'https://panel-paywin.vercel.app/protocolo-se-agente.jpg',
  'protocolo sorteo ecuazino': 'https://panel-paywin.vercel.app/protocolo-sorteo-ecuazino.jpg'
};
// Textos FIJOS (cortos, con el link de Más Parley). El número se cambia solo por el que esté "en uso" en Win -> Números.
// Comunidad de stakes (grupo de WhatsApp nuevo, 6 dic 2026): va en el pie de todas las piezas.
const STAKES_LINK = 'https://chat.whatsapp.com/CZtEJjh9WWA3OFbEZgfUf4';
const TEXTO_FIJO = {
  'protocolo buenos días': `☀️ *¡Buenos días, comunidad PAYWIN!*
Arrancamos el día con todo 💪 Recarga, juega y retira con nosotros, rápido y seguro.

📲 Recargas y retiros: *{NUMERO}*`,
  'protocolo recargas y retiros': `💰 *RECARGAS Y RETIROS CON PAYWIN*
Recarga desde *$1* y retira desde *$5* en *Más 1x2, Ecuabet y Ecuazino*. Escríbenos y te atendemos directo ⚡

📲 *{NUMERO}*`,
  'protocolo se agente': `🏆 *DEJA DE SER SOLO UN JUGADOR*
Sé agente de *Más Parley* con PAYWIN: administra tu propia plataforma, ten tus propios clientes y genera ingresos con cada recarga y retiro.

📲 Escríbeme y crea tu agencia: *{NUMERO}*`,
  'protocolo sorteo ecuazino': () => `🎁 *MEGA SORTEO PAYWIN x ECUAZINO* 🎁
Celebramos la *GRAN APERTURA de ECUAZINO* y los premios son para nuestra comunidad 🔥

🥇 *$150 en recarga* para tu cuenta
🥈 Botella de *Buchanan's*
🥉 *Paquete de streaming por 3 meses* (Netflix, HBO Max, Disney+ y Prime Video) para ver partidos, películas y series 📺

✅ *¿CÓMO PARTICIPAR?*
1️⃣ Regístrate en ECUAZINO con nuestro link
2️⃣ Haz una recarga desde *$5*
3️⃣ Envíanos la captura de tu registro y recarga
${lineaRegistro()}
📅 Sorteo: *24 de diciembre de 2026*
👥 Participan jugadores y agentes

📲 Dudas: *{NUMERO}*`
};

// PRUEBA: manda las piezas SOLO al WhatsApp del dueño (no a los grupos) y no marca nada como mandado.
const PRUEBA_JID = () => String(process.env.PROTOCOLO_PRUEBA_JID || '593963966434@s.whatsapp.net');
async function enviarPaso(step, templates, botUrl, botKey, soloA) {
  const f0 = TEXTO_FIJO[norm(step.nombre)];
  const fijo = typeof f0 === 'function' ? f0() : f0;
  const tpl = fijo ? { texto: fijo } : templates.get(norm(step.nombre));
  if (!tpl) return false; // todavía no se guardó esa publicidad -- se salta sin tumbar el resto
  // "imageUrl" es la foto en buena calidad guardada en Vercel Blob (publicidades nuevas);
  // "base64" queda de respaldo solo para publicidades guardadas ANTES de este cambio.
  const vigente = await numeroVigente();
  // Sin número en uso (Win -> Números) NO se manda: nunca sale el número personal ni uno viejo.
  if (!/^09\d{8}$/.test(vigente || '') || vigente === NUMERO_PERSONAL) throw new Error('No hay un número de la agencia en uso (Win -> Números). No mando para no publicar tu número personal.');
  if (tpl.texto) tpl.texto = String(tpl.texto).split('{NUMERO}').join(vigente);
  for (const jid of (soloA ? [soloA] : step.destinos)) {
    await enviarAlBot(botUrl, botKey, jid, corregirTelefono(conPie(tpl.texto || '', vigente), vigente), IMAGEN_FIJA[norm(step.nombre)] ? '' : (tpl.imageUrl ? '' : (tpl.base64 || '')), IMAGEN_FIJA[norm(step.nombre)] || tpl.imageUrl || '', IMAGEN_FIJA[norm(step.nombre)] ? 'image/jpeg' : (tpl.mediaType || 'image/jpeg'), !!soloA);
  }
  return true;
}

module.exports = async function handler(req, res) {
  if (!autorizar(req, res)) return; // candado: ver api/_auth.js
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.status(405).json({ error: 'Método no permitido.' });
    return;
  }

  const botUrl = process.env.WA_BOT_URL;
  const botKey = process.env.WA_BOT_API_KEY;
  if (!botUrl || !botKey) {
    res.status(500).json({ error: 'Falta configurar WA_BOT_URL y/o WA_BOT_API_KEY en Vercel.' });
    return;
  }

  // 13 dic 2026: botón "Publicidad del sorteo" del panel. { sorteo:'ver' } devuelve el texto listo (con el número en uso)
  // para mandarlo a clientes uno por uno; { sorteo:'grupos', jids:[...] } lo manda YA a esos grupos (no cuenta para el protocolo).
  const bodyS = (req.method === 'POST' && req.body) ? (typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body) : {};
  if (bodyS.sorteo) {
    try {
      const step = PROTOCOLO_STEPS.find((s) => norm(s.nombre) === 'protocolo sorteo ecuazino');
      if (bodyS.sorteo === 'ver') {
        const vigente = await numeroVigente();
        if (!/^09\d{8}$/.test(vigente || '') || vigente === NUMERO_PERSONAL) throw new Error('No hay un número de la agencia en uso (Win -> Números).');
        const texto = corregirTelefono(conPie(TEXTO_FIJO[norm(step.nombre)]().split('{NUMERO}').join(vigente), vigente), vigente);
        res.status(200).json({ ok: true, texto, imagen: IMAGEN_FIJA[norm(step.nombre)] });
        return;
      }
      const jids = (Array.isArray(bodyS.jids) ? bodyS.jids : []).map(String).filter((j) => /@g\.us$/.test(j));
      if (!jids.length) { res.status(400).json({ ok: false, error: 'Elige al menos un grupo.' }); return; }
      const enviados = [], fallidos = [];
      for (const jid of jids) {
        try { await enviarPaso(step, new Map(), botUrl, botKey, jid); enviados.push(jid); }
        catch (e) { fallidos.push({ jid, error: e.message }); }
      }
      res.status(200).json({ ok: fallidos.length === 0, enviados, fallidos, error: fallidos.length ? fallidos[0].error : undefined });
    } catch (e) { res.status(200).json({ ok: false, error: e.message }); }
    return;
  }

  // Pedido de un solo paso suelto (ej: "manda ya la de buenos días"): viene en el body del POST.
  let soloPaso = '', forzar = false, prueba = false;
  if (req.method === 'POST' && req.body) {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body;
    soloPaso = norm(body.step || '');
    forzar = body.forzar === true; // solo desde el panel y con confirmación: manda aunque diga que ya salió
    prueba = body.prueba === true;
    var pruebaDestino = String(body.destino || 'yo'), pruebaPaso = norm(body.paso || '');
  }
  if (prueba) {
    // destino: 'yo' (tu WhatsApp) o 'gratis1' / 'gratis2' / 'gratis3' (UNA sola comunidad). paso: una pieza o vacío = las 3.
    // No marca nada como mandado: el de las 8 a. m. sale normal. Sin sticker separador, para que sea fácil borrarlo.
    const destinoJid = { gratis1: GRATIS_JIDS[0], gratis2: GRATIS_JIDS[1], gratis3: GRATIS_JIDS[2] }[pruebaDestino] || PRUEBA_JID();
    const pasos = pruebaPaso ? PROTOCOLO_STEPS.filter((s) => norm(s.nombre) === pruebaPaso) : PROTOCOLO_STEPS;
    if (!pasos.length) { res.status(400).json({ ok: false, error: 'No reconozco esa pieza.' }); return; }
    try {
      const templates = await fetchTemplatesByName(); const enviados = [];
      for (const step of pasos) if (await enviarPaso(step, templates, botUrl, botKey, destinoJid)) enviados.push(step.nombre);
      res.status(200).json({ ok: true, prueba: true, enviados });
    } catch (e) { res.status(200).json({ ok: false, prueba: true, error: e.message }); }
    return;
  }

  try {
    const today = ecuadorDateStr();
    const estado = await getDedupeState(today);
    const sentSteps = forzar && !soloPaso ? new Set() : estado.sentSteps;
    const horas = estado.horas || {};
    const detalleHoy = () => PROTOCOLO_STEPS.filter((x) => estado.sentSteps.has(norm(x.nombre))).map((x) => x.nombre.replace('protocolo ', '') + (horas[norm(x.nombre)] ? ' (' + horas[norm(x.nombre)] + ')' : '')).join(', ');

    if (soloPaso) {
      const step = PROTOCOLO_STEPS.find(s => norm(s.nombre) === soloPaso);
      if (!step) {
        res.status(400).json({ ok: false, error: 'No reconozco ese paso del protocolo.' });
        return;
      }
      if (!forzar && sentSteps.has(norm(step.nombre))) {
        res.status(200).json({ ok: true, skipped: true, paso: step.nombre, reason: 'Esa pieza ya se había mandado hoy.', detalle: detalleHoy() });
        return;
      }
      const templates = await fetchTemplatesByName();
      try {
        const enviado = await enviarPaso(step, templates, botUrl, botKey);
        if (!enviado) {
          res.status(200).json({ ok: true, skipped: true, paso: step.nombre, reason: 'Todavía no está guardada esa publicidad.' });
          return;
        }
      } catch (stepErr) {
        console.error(`Error mandando el paso "${step.nombre}":`, stepErr);
        res.status(200).json({ ok: false, paso: step.nombre, error: stepErr.message });
        return;
      }
      sentSteps.add(norm(step.nombre)); horas[norm(step.nombre)] = horaEc();
      await setDedupeState(today, sentSteps, horas);
      if (sentSteps.size === PROTOCOLO_STEPS.length) await agregarNovedad('protocolo', 'Protocolo de la mañana completo', 'Ya salieron las 4 piezas del día (buenos días, recargas y retiros, sé agente, sorteo ECUAZINO).');
      res.status(200).json({ ok: true, skipped: false, paso: step.nombre });
      return;
    }

    // Modo completo (cron de las 8am, o "manda ya todo el protocolo"): manda solo lo que
    // falte -- lo que ya se mandó hoy (a mano, paso por paso) se saltea sin repetirlo.
    if (sentSteps.size === PROTOCOLO_STEPS.length) {
      res.status(200).json({ ok: true, skipped: true, reason: 'El protocolo de hoy ya se había mandado completo.', detalle: detalleHoy() });
      return;
    }

    const templates = await fetchTemplatesByName();
    const enviadosAhora = [];
    const yaEstaban = [];
    const missing = [];
    const fallidos = [];

    // IMPORTANTE: cada paso va en su propio try/catch. Si uno falla (ej. el bot no responde a
    // tiempo con un grupo), los pasos anteriores que SÍ se mandaron bien no se deben perder --
    // si una excepción se escapara del for y cortara el guardado de abajo, el próximo intento
    // repetiría desde el primer paso una y otra vez (eso fue justo el bug: se quedaba
    // repitiendo solo "buenos días" porque un paso siguiente fallaba y nunca se guardaba el
    // progreso).
    for (const step of PROTOCOLO_STEPS) {
      if (sentSteps.has(norm(step.nombre))) { yaEstaban.push(step.nombre); continue; }
      try {
        const enviado = await enviarPaso(step, templates, botUrl, botKey);
        if (!enviado) { missing.push(step.nombre); continue; }
        sentSteps.add(norm(step.nombre)); horas[norm(step.nombre)] = horaEc();
        enviadosAhora.push(step.nombre);
        try { await setDedupeState(today, sentSteps, horas); } catch (e) { console.error('No pude guardar el avance:', e); }
      } catch (stepErr) {
        console.error(`Error mandando el paso "${step.nombre}":`, stepErr);
        fallidos.push({ paso: step.nombre, error: stepErr.message });
      }
    }

    await setDedupeState(today, sentSteps, horas);
    if (sentSteps.size === PROTOCOLO_STEPS.length && enviadosAhora.length) {
      await agregarNovedad('protocolo', 'Protocolo de la mañana enviado', 'Salieron las 4 piezas del día: buenos días, recargas y retiros, sé agente, sorteo ECUAZINO.');
    } else if (fallidos.length || missing.length) {
      const partes = [];
      if (enviadosAhora.length) partes.push('Enviado: ' + enviadosAhora.join(', '));
      if (fallidos.length) partes.push('Falló: ' + fallidos.map(f => f.paso).join(', '));
      if (missing.length) partes.push('Falta guardar la publicidad: ' + missing.join(', '));
      await agregarNovedad('alerta', 'El protocolo de la mañana quedó incompleto', partes.join(' · '));
    }
    res.status(200).json({ ok: true, skipped: false, enviadosAhora, yaEstaban, missing, fallidos, totalSteps: PROTOCOLO_STEPS.length });
  } catch (e) {
    console.error('Error en el protocolo de la mañana:', e);
    res.status(500).json({ error: 'No se pudo mandar el protocolo.', detalle: e.message });
  }
};
