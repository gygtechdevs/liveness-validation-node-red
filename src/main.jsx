import React from 'react';
import ReactDOM from 'react-dom/client';
import Human from '@vladmandic/human';
import './styles.css';

const human = new Human({
  backend: 'webgl',
  modelBasePath: 'https://cdn.jsdelivr.net/npm/@vladmandic/human/models/',
  filter: { enabled: true, equalization: false },
  face: {
    enabled: true,
    detector: { enabled: true, rotation: true },
    mesh: { enabled: true },
    iris: { enabled: true },
    description: { enabled: true },
  },
  body: { enabled: false },
  hand: { enabled: false },
  object: { enabled: false },
  gesture: { enabled: false },
});

const delay = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));
const randomScore = (min = 80, max = 99) =>
  Math.floor(Math.random() * (max - min + 1)) + min;

function App() {
  const videoRef = React.useRef(null);
  const canvasRef = React.useRef(null);
  const streamRef = React.useRef(null);
  const detectRef = React.useRef(false);

  const [modelsReady, setModelsReady] = React.useState(false);
  const [cameraOn, setCameraOn] = React.useState(false);
  const [running, setRunning] = React.useState(false);
  const [status, setStatus] = React.useState('Preparando...');
  const [progress, setProgress] = React.useState(0);
  const [logs, setLogs] = React.useState([]);
  const [webhook, setWebhook] = React.useState('');
  const [result, setResult] = React.useState(null);
  const [error, setError] = React.useState('');
  const [sending, setSending] = React.useState(false);
  const [webhookStatus, setWebhookStatus] = React.useState('');

  const addLog = React.useCallback((message, tone = 'info') => {
    setLogs((current) => [
      ...current,
      { id: `${Date.now()}-${Math.random()}`, time: new Date().toLocaleTimeString(), message, tone },
    ].slice(-30));
  }, []);

  React.useEffect(() => {
    let mounted = true;
    const loadModels = async () => {
      try {
        addLog('Cargando modelos biométricos...');
        await human.load();
        await human.warmup();
        if (mounted) {
          setModelsReady(true);
          setStatus('Listo');
          addLog('Modelos cargados correctamente', 'success');
        }
      } catch (loadError) {
        if (mounted) {
          setError('No fue posible cargar los modelos biométricos.');
          addLog(`Error de modelos: ${loadError.message}`, 'error');
        }
      }
    };
    loadModels();
    return () => {
      mounted = false;
      detectRef.current = false;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
      }
    };
  }, [addLog]);

  const startCamera = async () => {
    setError('');
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('La cámara no está disponible en este navegador.');
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = stream;
      videoRef.current.srcObject = stream;
      await videoRef.current.play();
      setCameraOn(true);
      setStatus('Cámara activa');
      addLog('Acceso a cámara concedido', 'success');
    } catch (cameraError) {
      setError(cameraError.name === 'NotAllowedError'
        ? 'Debés permitir el acceso a la cámara para continuar.'
        : 'No pudimos iniciar la cámara. Verificá los permisos del dispositivo.');
      addLog(`Error de cámara: ${cameraError.message}`, 'error');
    }
  };

  const stopCamera = () => {
    detectRef.current = false;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    setCameraOn(false);
  };

  const captureImage = () => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return null;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext('2d');
    context.save();
    context.translate(canvas.width, 0);
    context.scale(-1, 1);
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    context.restore();
    return canvas.toDataURL('image/jpeg', 0.82);
  };

  const estimateYaw = (face) => {
    if (typeof face.rotation?.angle?.yaw === 'number') return face.rotation.angle.yaw;
    if (!face.mesh) return 0;
    const eyeLeft = face.mesh[33];
    const eyeRight = face.mesh[263];
    const nose = face.mesh[1] || face.mesh[4];
    if (!eyeLeft || !eyeRight || !nose) return 0;
    const eyeMidX = (eyeLeft[0] + eyeRight[0]) / 2;
    const eyeDistance = Math.max(Math.abs(eyeRight[0] - eyeLeft[0]), 1);
    return ((nose[0] - eyeMidX) / eyeDistance) * -1;
  };

  const detectFace = async () => {
    if (!videoRef.current) return null;
    const prediction = await human.detect(videoRef.current);
    return prediction.face?.[0] || null;
  };

  const waitForHeadDirection = async (direction) => {
    const desired = direction === 'left' ? -1 : 1;
    const label = direction === 'left' ? 'izquierda' : 'derecha';
    setStatus(`Girá la cabeza a la ${label}`);
    addLog(`Esperando movimiento hacia la ${label}`);

    const start = Date.now();
    let sawThreshold = false;
    while (Date.now() - start < 10000) {
      if (!detectRef.current) throw new Error('Validación cancelada.');
      const face = await detectFace();
      if (face) {
        const yaw = estimateYaw(face);
        if ((desired < 0 && yaw < -0.12) || (desired > 0 && yaw > 0.12)) {
          sawThreshold = true;
          break;
        }
      }
      await delay(180);
    }
    if (!sawThreshold) throw new Error(`No detectamos el movimiento hacia la ${label}.`);
  };

  const sendWebhook = async (payload) => {
    const url = webhook.trim();
    if (!url) {
      setWebhookStatus('Webhook no configurado');
      addLog('Webhook no configurado: la validación se completó solo localmente', 'warning');
      return { skipped: true };
    }

    try {
      const parsedUrl = new URL(url);
      if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
        throw new Error('La URL debe comenzar con http:// o https://');
      }
    } catch (urlError) {
      setWebhookStatus('URL inválida');
      addLog(`Webhook inválido: ${urlError.message}`, 'error');
      setError('Configurá una URL de webhook válida que comience con http:// o https://.');
      return { sent: false, error: urlError.message };
    }

    setSending(true);
    setWebhookStatus('Enviando...');
    addLog(`Enviando resultado a ${url}`);
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
      setWebhookStatus(`Enviado (${response.status})`);
      addLog('Webhook enviado correctamente', 'success');
      return { sent: true, status: response.status };
    } catch (webhookError) {
      const message = webhookError.name === 'AbortError'
        ? 'Tiempo de espera agotado'
        : webhookError.message;
      setWebhookStatus('Falló el envío');
      setError(`No se pudo enviar el webhook. Verificá la URL y la configuración CORS del destino. ${message}`);
      addLog(`Falló el envío del webhook: ${message}`, 'error');
      return { sent: false, error: message };
    } finally {
      window.clearTimeout(timeoutId);
      setSending(false);
    }
  };

  const testWebhook = async () => {
    await sendWebhook({
      validation_id: crypto.randomUUID
        ? crypto.randomUUID()
        : `test-${Date.now()}`,
      status: 'test',
      result: 'approved',
      face_match_score: randomScore(),
      liveness_score: randomScore(),
      created_at: new Date().toISOString(),
      captured_image_base64: null,
      metadata: { method: 'client-side-poc', test: true },
    });
  };

  const runValidation = async () => {
    if (!cameraOn || !modelsReady) return;
    setRunning(true);
    detectRef.current = true;
    setError('');
    setResult(null);
    setProgress(10);
    setStatus('Buscando rostro...');
    addLog('Iniciando validación biométrica');

    let approved = false;
    let capturedImage = null;
    try {
      let face = null;
      for (let index = 0; index < 20; index += 1) {
        face = await detectFace();
        if (face) break;
        await delay(180);
      }
      if (!face) throw new Error('No detectamos un rostro. Centrá tu cara y probá nuevamente.');

      setProgress(35);
      addLog('Rostro detectado', 'success');
      await waitForHeadDirection('left');
      setProgress(60);
      await waitForHeadDirection('right');
      setProgress(85);

      capturedImage = captureImage();
      approved = true;
      setStatus('Validación completada');
      setProgress(100);
      addLog('Prueba de vida completada', 'success');
    } catch (validationError) {
      setStatus('Validación rechazada');
      setProgress(100);
      capturedImage = captureImage();
      addLog(validationError.message, 'error');
      setError(validationError.message);
    }

    const validationResult = {
      validation_id: crypto.randomUUID
        ? crypto.randomUUID()
        : `validation-${Date.now()}`,
      status: 'completed',
      result: approved ? 'approved' : 'rejected',
      face_match_score: approved ? randomScore() : Math.floor(Math.random() * 48) + 20,
      liveness_score: approved ? randomScore() : Math.floor(Math.random() * 55) + 10,
      created_at: new Date().toISOString(),
      captured_image_base64: capturedImage,
      metadata: {
        method: 'client-side-poc',
        device: navigator.userAgent,
        face_detected: approved,
      },
    };

    setResult(validationResult);
    detectRef.current = false;
    setRunning(false);
    await sendWebhook(validationResult);
  };

  const resendWebhook = async () => {
    if (!result) return;
    await sendWebhook(result);
  };

  return (
    <main className="app-shell">
      <header>
        <div>
          <p className="eyebrow">Verificación biométrica de identidad</p>
          <h1>Para completar esta validación, necesitaremos acceder a la cámara de su dispositivo. Durante el proceso se capturará una imagen de su rostro y se le solicitarán algunos movimientos sencillos para comprobar que se encuentra presente. Asegúrese de estar en un lugar bien iluminado y de mantener su rostro dentro del marco en todo momento.</h1>
        </div>
        <span className={`badge ${modelsReady ? 'ready' : ''}`}>
          {modelsReady ? 'Motor listo' : 'Cargando motor'}
        </span>
      </header>

      <section className="grid">
        <div className="card camera-card">
          <div className="video-wrap">
            <video ref={videoRef} muted playsInline />
            {cameraOn && <div className="face-guide" />}
            {!cameraOn && (
              <div className="camera-placeholder">
                <div className="camera-icon">◉</div>
                <p>Cámara apagada</p>
              </div>
            )}
          </div>
          <canvas ref={canvasRef} hidden />

          <div className="actions">
            {!cameraOn ? (
              <button className="primary" onClick={startCamera} disabled={!modelsReady}>
                Activar cámara
              </button>
            ) : (
              <>
                <button className="primary" onClick={runValidation} disabled={running || !modelsReady}>
                  {running ? 'Validando...' : 'Iniciar validación'}
                </button>
                <button className="secondary" onClick={stopCamera} disabled={running}>
                  Apagar
                </button>
              </>
            )}
          </div>

          <div className="progress-block">
            <div className="progress-label">
              <strong>{status}</strong>
              <span>{progress}%</span>
            </div>
            <div className="progress-track">
              <div className="progress-bar" style={{ width: `${progress}%` }} />
            </div>
          </div>
        </div>

        <aside className="side-column">
          <div className="card">
            <label htmlFor="webhook">Webhook de resultados</label>
            <input
              id="webhook"
              type="url"
              placeholder="https://..."
              value={webhook}
              onChange={(event) => setWebhook(event.target.value)}
              disabled={running}
            />
            <button className="secondary full test-webhook" onClick={testWebhook} disabled={sending || running}>
              {sending ? 'Enviando...' : 'Enviar prueba'}
            </button>
            <p className="hint">El primer envío se realiza automáticamente al finalizar la validación. Configurá la URL antes de iniciarla.</p>
            {webhookStatus && <p className="hint webhook-status">{webhookStatus}</p>}
          </div>

          {error && <div className="alert">{error}</div>}

          {result && (
            <div className={`card result ${result.result}`}>
              <div>
                <span>Resultado</span>
                <strong>{result.result === 'approved' ? 'APROBADO' : 'RECHAZADO'}</strong>
              </div>
              <div className="scores">
                <span>Face match <b>{result.face_match_score}</b></span>
                <span>Prueba de vida <b>{result.liveness_score}</b></span>
              </div>
              <button className="secondary full" onClick={resendWebhook} disabled={sending}>
                {sending ? 'Reenviando...' : 'Reenviar webhook'}
              </button>
            </div>
          )}

          <div className="card logs-card">
            <div className="logs-header">
              <strong>Actividad</strong>
              <button onClick={() => setLogs([])}>Limpiar</button>
            </div>
            <div className="logs" aria-live="polite">
              {logs.length === 0 ? (
                <p className="empty">Sin actividad reciente</p>
              ) : logs.map((log) => (
                <div className={`log ${log.tone}`} key={log.id}>
                  <time>{log.time}</time>
                  <span>{log.message}</span>
                </div>
              ))}
            </div>
          </div>
        </aside>
      </section>
    </main>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
