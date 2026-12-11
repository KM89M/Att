import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { LiveServerMessage, Modality } from '@google/genai';
import { WebSocket, WebSocketServer } from 'ws';
import {
  processAttendanceAssistant,
  processAttendanceScan,
} from './server/attendanceAi';
import {
  buildLiveVoiceSystemInstruction,
  liveAi,
  processDocumentAnalysis,
  processSemanticSearch,
} from './server/advancedAi';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: '40mb' }));

function sendApiError(res: express.Response, err: unknown, fallbackMessage: string) {
  const statusCode =
    err && typeof err === 'object' && 'statusCode' in err
      ? Number((err as { statusCode: number }).statusCode)
      : 500;
  const message = err instanceof Error ? err.message : fallbackMessage;
  res.status(statusCode).json({ error: message });
}

app.post('/api/attendance/scan', async (req, res) => {
  try {
    const result = await processAttendanceScan(req.body);
    res.json(result);
  } catch (err: unknown) {
    console.error('Attendance scan error:', err);
    sendApiError(res, err, 'حدث خطأ أثناء تحليل صورة ورقة الحضور.');
  }
});

app.post('/api/attendance/assistant', async (req, res) => {
  try {
    const result = await processAttendanceAssistant(req.body);
    res.json(result);
  } catch (err: unknown) {
    console.error('Assistant error:', err);
    sendApiError(res, err, 'حدث خطأ أثناء استشارة المساعد الذكي.');
  }
});

app.post('/api/documents/analyze', async (req, res) => {
  try {
    const result = await processDocumentAnalysis(req.body);
    res.json(result);
  } catch (err: unknown) {
    console.error('Document analysis error:', err);
    sendApiError(res, err, 'حدث خطأ أثناء تحليل الملف المرفق.');
  }
});

app.post('/api/search/semantic', async (req, res) => {
  try {
    const result = await processSemanticSearch(req.body);
    res.json(result);
  } catch (err: unknown) {
    console.error('Semantic search error:', err);
    sendApiError(res, err, 'حدث خطأ أثناء تنفيذ البحث الدلالي.');
  }
});

function setupLiveVoiceWebSocket(server: http.Server) {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const reqUrl = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
    if (reqUrl.pathname === '/api/live') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  wss.on('connection', (clientWs: WebSocket) => {
    let sessionPromise: Promise<Awaited<ReturnType<typeof liveAi.live.connect>>> | null = null;
    let activeSession: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
    let closed = false;

    const safeSend = (payload: Record<string, unknown>) => {
      if (!closed && clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    const ensureSession = (initialContext?: unknown) => {
      if (sessionPromise) return sessionPromise;

      if (!process.env.GEMINI_API_KEY) {
        safeSend({
          type: 'error',
          message: 'مفتاح Gemini API غير متوفر في إعدادات الخادم (GEMINI_API_KEY).',
        });
        return null;
      }

      const systemInstruction = buildLiveVoiceSystemInstruction(initialContext);

      sessionPromise = liveAi.live
        .connect({
          model: 'gemini-4-live',
          config: {
            responseModalities: [Modality.AUDIO],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: 'Zephyr' },
              },
            },
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            systemInstruction,
          },
          callbacks: {
            onopen: () => {
              safeSend({ type: 'ready' });
            },
            onmessage: (message: LiveServerMessage) => {
              const content = message.serverContent;
              if (content?.inputTranscription?.text) {
                safeSend({
                  type: 'inputTranscript',
                  text: content.inputTranscription.text,
                });
              }
              if (content?.outputTranscription?.text) {
                safeSend({
                  type: 'outputTranscript',
                  text: content.outputTranscription.text,
                });
              }
              for (const part of content?.modelTurn?.parts ?? []) {
                if (part.inlineData?.data) {
                  safeSend({
                    type: 'audio',
                    audio: part.inlineData.data,
                  });
                }
              }
              if (content?.interrupted) {
                safeSend({ type: 'interrupted' });
              }
              if (content?.turnComplete) {
                safeSend({ type: 'turnComplete' });
              }
            },
            onerror: (err: unknown) => {
              console.error('Gemini Live error:', err);
              safeSend({
                type: 'error',
                message: 'انقطع الاتصال الصوتي مع نموذج Gemini Live. يرجى إعادة المحاولة.',
              });
            },
            onclose: () => {
              safeSend({ type: 'closed' });
            },
          },
        })
        .then((session) => {
          activeSession = session;
          if (closed) {
            try {
              session.close();
            } catch {
              // ignore close error
            }
          }
          return session;
        })
        .catch((err: unknown) => {
          console.error('Failed to connect Gemini Live:', err);
          safeSend({
            type: 'error',
            message:
              err instanceof Error
                ? `تعذر بدء الجلسة الصوتية: ${err.message}`
                : 'تعذر بدء الجلسة الصوتية.',
          });
          throw err;
        });

      return sessionPromise;
    };

    // Auto-start if client does not send an explicit init message within 400ms
    const fallbackInitTimer = setTimeout(() => {
      if (!sessionPromise && !closed) {
        void ensureSession();
      }
    }, 400);

    clientWs.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          audio?: string;
          text?: string;
          context?: unknown;
        };

        if (msg.type === 'init') {
          clearTimeout(fallbackInitTimer);
          await ensureSession(msg.context);
          return;
        }

        if (msg.type === 'context' && activeSession) {
          activeSession.sendContextUpdate({
            systemInstruction: buildLiveVoiceSystemInstruction(msg.context),
          });
          return;
        }

        const pending = ensureSession(msg.context);
        if (!pending) return;
        const session = await pending;

        if (msg.audio) {
          session.sendRealtimeInput({
            audio: {
              data: msg.audio,
              mimeType: 'audio/pcm;rate=16000',
            },
          });
        } else if (msg.text && msg.text.trim()) {
          session.sendRealtimeInput({
            text: msg.text.trim(),
          });
        }
      } catch (err) {
        console.error('WebSocket message error:', err);
      }
    });

    clientWs.on('close', () => {
      closed = true;
      clearTimeout(fallbackInitTimer);
      if (activeSession) {
        try {
          activeSession.close();
        } catch {
          // ignore
        }
      }
    });
  });
}

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const server = http.createServer(app);
  setupLiveVoiceWebSocket(server);

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
