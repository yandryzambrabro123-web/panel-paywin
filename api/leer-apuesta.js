const { autorizar } = require('./_auth');
const { anotarGasto } = require('./_gasto');
// Función serverless de Vercel: lee una captura de una apuesta GANADA (de una casa de
// apuestas) usando la API de Anthropic, y devuelve lo invertido/devuelto que detecta para
// que el panel calcule la comisión del pronosticador — la persona confirma antes de guardar.
//
// La API key vive SOLO aquí, como variable de entorno en Vercel (ANTHROPIC_API_KEY) —
// nunca se expone en el index.html ni llega al navegador.

const SYSTEM_PROMPT = `Eres un lector de capturas de apuestas deportivas ganadas para "PayWin", un negocio ecuatoriano de pronósticos deportivos y apuestas.

Vas a recibir una captura de pantalla de una casa de apuestas (como Ecuabet, OneXBet, Bet365, Más Parley, etc.) mostrando el detalle de una apuesta que SE GANÓ: normalmente muestra el pick/selección, la cuota, el monto apostado (invertido/stake) y el monto que se cobró o pagó (devuelto/ganancia total, incluyendo el capital).

Reglas:
- "invested": el monto apostado/invertido (stake). Si la imagen dice "Apuesta", "Monto apostado" o similar, usa ese valor.
- "returned": el monto total devuelto/cobrado/pagado — el pago completo que ya incluye el capital apostado más la ganancia — una vez que la apuesta YA se ganó. Suele decir "Ganancia potencial", "Pago", "Cobrado" o similar.
- "pick": una descripción breve de la selección apostada (equipo, mercado, etc.) si se puede leer.
- Si algún dato no queda claro, pon null en ese campo específico. No inventes montos que no puedas leer con razonable certeza.

Responde ÚNICAMENTE con un JSON válido, sin texto antes ni después, sin bloques de código markdown (sin \`\`\`), con EXACTAMENTE estos campos:
{"pick": "texto_o_null", "invested": numero_o_null, "returned": numero_o_null, "confidence": "alta|media|baja", "detectedText": "texto breve clave que leíste", "reason": "explicación breve de por qué leíste esto"}`;

function extractJson(text) {
  if (!text) return null;
  let cleaned = text.trim();
  // por si el modelo igual lo envuelve en ```json ... ```
  cleaned = cleaned.replace(/^```(json)?/i, '').replace(/```$/, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch (e) {
    return null;
  }
}

module.exports = async function handler(req, res) {
  if (!autorizar(req, res)) return; // candado: ver api/_auth.js
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Método no permitido.' });
    return;
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    res.status(500).json({ error: 'Falta configurar ANTHROPIC_API_KEY en las variables de entorno de Vercel.' });
    return;
  }

  try {
    const { imageBase64, mediaType } = req.body || {};
    if (!imageBase64) {
      res.status(400).json({ error: 'No llegó ninguna imagen.' });
      return;
    }

    const apiRes = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        model: 'claude-sonnet-5',
        max_tokens: 500,
        system: SYSTEM_PROMPT,
        messages: [{
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: mediaType || 'image/jpeg', data: imageBase64 } },
            { type: 'text', text: 'Lee esta apuesta ganada y responde solo con el JSON pedido.' }
          ]
        }]
      })
    });

    if (!apiRes.ok) {
      const errText = await apiRes.text();
      console.error('Error de Anthropic:', apiRes.status, errText);
      res.status(502).json({ error: 'La lectura falló (servicio de IA). Intenta de nuevo o regístrala manual.' });
      return;
    }

    const data = await apiRes.json();
    await anotarGasto('leer_apuesta', data);
    const textBlock = (data.content || []).find(b => b.type === 'text');
    const parsed = extractJson(textBlock ? textBlock.text : '');

    if (!parsed) {
      res.status(200).json({
        pick: null, invested: null, returned: null,
        confidence: 'baja', detectedText: '', reason: 'No se pudo interpretar la respuesta. Completa los datos manualmente.'
      });
      return;
    }

    res.status(200).json(parsed);
  } catch (e) {
    console.error('Error leyendo apuesta:', e);
    res.status(500).json({ error: 'No se pudo leer la apuesta. Intenta de nuevo o regístrala manual.' });
  }
};
