import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bot,
  Loader2,
  MessageSquare,
  Mic,
  MicOff,
  PhoneOff,
  RotateCcw,
  Send,
  User as UserIcon,
  Volume2,
} from 'lucide-react';
import type {
  AttendanceRecord,
  AttendanceSession,
  LiveTranscriptEntry,
} from '../types';

interface AttendanceAssistantProps {
  sessions: AttendanceSession[];
  records: AttendanceRecord[];
  loading: boolean;
  onNavigateToScan: () => void;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
}

type AssistantMode = 'text' | 'voice';
type VoiceStatus = 'idle' | 'connecting' | 'connected' | 'error';

const SUGGESTED_QUESTIONS = [
  'كم عدد الحضور والغياب اليوم؟',
  'من هم الطلبة الغائبون في آخر محاضرة؟',
  'ما هي المواد التي فيها نقص محاضرات أو انخفاض في الحضور؟',
  'من هم الطلبة الأكثر غياباً؟',
  'أعطني ملخص الحضور الكامل لكل مادة',
];

function getTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function float32ToPcm16Base64(input: Float32Array): string {
  const buffer = new ArrayBuffer(input.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64Pcm24kToFloat32(base64: string): Float32Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const view = new DataView(bytes.buffer);
  const sampleCount = Math.floor(bytes.byteLength / 2);
  const float32 = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    float32[i] = view.getInt16(i * 2, true) / 32768;
  }
  return float32;
}

export const AttendanceAssistant: React.FC<AttendanceAssistantProps> = ({
  sessions,
  records,
  loading,
  onNavigateToScan,
}) => {
  const [mode, setMode] = useState<AssistantMode>('text');

  // Text Chat State
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listEndRef = useRef<HTMLDivElement | null>(null);

  // Live Voice State
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus>('idle');
  const [isMuted, setIsMuted] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [transcripts, setTranscripts] = useState<LiveTranscriptEntry[]>([]);
  const [isModelSpeaking, setIsModelSpeaking] = useState(false);

  // Refs for audio/WebSocket lifecycle (avoid stale closures in audio callbacks)
  const wsRef = useRef<WebSocket | null>(null);
  const inputAudioCtxRef = useRef<AudioContext | null>(null);
  const outputAudioCtxRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const isMutedRef = useRef<boolean>(false);
  const voiceTranscriptEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    isMutedRef.current = isMuted;
  }, [isMuted]);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  useEffect(() => {
    voiceTranscriptEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [transcripts]);

  const stopQueuedPlayback = useCallback(() => {
    for (const src of activeSourcesRef.current) {
      try {
        src.stop();
      } catch {
        // already stopped
      }
    }
    activeSourcesRef.current.clear();
    if (outputAudioCtxRef.current) {
      nextStartTimeRef.current = outputAudioCtxRef.current.currentTime;
    } else {
      nextStartTimeRef.current = 0;
    }
    setIsModelSpeaking(false);
  }, []);

  const stopVoiceSession = useCallback(() => {
    stopQueuedPlayback();

    if (processorRef.current) {
      processorRef.current.onaudioprocess = null;
      try {
        processorRef.current.disconnect();
      } catch {
        // ignore
      }
      processorRef.current = null;
    }

    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.disconnect();
      } catch {
        // ignore
      }
      sourceNodeRef.current = null;
    }

    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }

    if (inputAudioCtxRef.current) {
      void inputAudioCtxRef.current.close().catch(() => {});
      inputAudioCtxRef.current = null;
    }

    if (outputAudioCtxRef.current) {
      void outputAudioCtxRef.current.close().catch(() => {});
      outputAudioCtxRef.current = null;
    }

    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }

    setVoiceStatus('idle');
    setIsMuted(false);
    isMutedRef.current = false;
  }, [stopQueuedPlayback]);

  useEffect(() => {
    return () => {
      stopVoiceSession();
    };
  }, [stopVoiceSession]);

  const schedulePcm24kAudio = useCallback((base64Audio: string) => {
    const ctx = outputAudioCtxRef.current;
    if (!ctx) return;

    const float32 = base64Pcm24kToFloat32(base64Audio);
    if (float32.length === 0) return;

    const audioBuffer = ctx.createBuffer(1, float32.length, 24000);
    audioBuffer.getChannelData(0).set(float32);

    const startTime = Math.max(ctx.currentTime, nextStartTimeRef.current);
    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(ctx.destination);

    source.onended = () => {
      activeSourcesRef.current.delete(source);
      if (activeSourcesRef.current.size === 0) {
        setIsModelSpeaking(false);
      }
    };

    activeSourcesRef.current.add(source);
    setIsModelSpeaking(true);
    source.start(startTime);
    nextStartTimeRef.current = startTime + audioBuffer.duration;
  }, []);

  const appendTranscript = useCallback((role: 'user' | 'model', chunk: string) => {
    const clean = chunk;
    if (!clean) return;
    setTranscripts((prev) => {
      const last = prev[prev.length - 1];
      if (last && last.role === role) {
        const updated = [...prev];
        updated[updated.length - 1] = {
          ...last,
          text: `${last.text}${clean}`,
        };
        return updated;
      }
      return [
        ...prev,
        {
          id: `vt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          role,
          text: clean,
          timestamp: Date.now(),
        },
      ];
    });
  }, []);

  const startVoiceSession = async () => {
    if (voiceStatus === 'connecting' || voiceStatus === 'connected') return;

    setVoiceError(null);
    setVoiceStatus('connecting');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate: 16000,
          echoCancellation: true,
          noiseSuppression: true,
        },
      });
      mediaStreamRef.current = stream;

      const inputCtx = new AudioContext({ sampleRate: 16000 });
      const outputCtx = new AudioContext({ sampleRate: 24000 });
      if (inputCtx.state === 'suspended') await inputCtx.resume();
      if (outputCtx.state === 'suspended') await outputCtx.resume();

      inputAudioCtxRef.current = inputCtx;
      outputAudioCtxRef.current = outputCtx;
      nextStartTimeRef.current = outputCtx.currentTime;

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/api/live`);
      wsRef.current = ws;

      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            type: 'init',
            context: {
              todayDate: getTodayIso(),
              sessions,
              records,
            },
          })
        );

        const source = inputCtx.createMediaStreamSource(stream);
        const processor = inputCtx.createScriptProcessor(4096, 1, 1);
        sourceNodeRef.current = source;
        processorRef.current = processor;

        processor.onaudioprocess = (event) => {
          if (isMutedRef.current) return;
          if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
          const channelData = event.inputBuffer.getChannelData(0);
          const base64 = float32ToPcm16Base64(channelData);
          wsRef.current.send(JSON.stringify({ audio: base64 }));
        };

        source.connect(processor);
        processor.connect(inputCtx.destination);
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data as string) as {
            type?: string;
            audio?: string;
            text?: string;
            message?: string;
          };

          if (msg.type === 'ready') {
            setVoiceStatus('connected');
          } else if (msg.type === 'audio' && msg.audio) {
            schedulePcm24kAudio(msg.audio);
          } else if (msg.type === 'inputTranscript' && msg.text) {
            appendTranscript('user', msg.text);
          } else if (msg.type === 'outputTranscript' && msg.text) {
            appendTranscript('model', msg.text);
          } else if (msg.type === 'interrupted') {
            stopQueuedPlayback();
          } else if (msg.type === 'error') {
            setVoiceError(msg.message || 'حدث خطأ في المحادثة الصوتية.');
            stopVoiceSession();
            setVoiceStatus('error');
          } else if (msg.type === 'closed') {
            stopVoiceSession();
          }
        } catch {
          // ignore malformed frames
        }
      };

      ws.onerror = () => {
        setVoiceError('تعذر الاتصال بخادم المحادثة الصوتية المباشرة.');
        stopVoiceSession();
        setVoiceStatus('error');
      };

      ws.onclose = () => {
        if (wsRef.current === ws) {
          stopVoiceSession();
        }
      };
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'تعذر الوصول إلى الميكروفون لبدء المحادثة الصوتية.';
      setVoiceError(msg);
      stopVoiceSession();
      setVoiceStatus('error');
    }
  };

  const askQuestion = async (questionText: string) => {
    const clean = questionText.trim();
    if (!clean || sending) return;

    setError(null);
    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      text: clean,
    };

    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setInput('');
    setSending(true);

    try {
      const response = await fetch('/api/attendance/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: clean,
          history: messages.map((m) => ({ role: m.role, text: m.text })),
          context: {
            todayDate: getTodayIso(),
            sessions,
            records,
          },
        }),
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data?.error || 'تعذر الحصول على رد من المساعد الذكي.');
      }

      const modelMsg: ChatMessage = {
        id: `m_${Date.now()}`,
        role: 'model',
        text: String(data.answer ?? ''),
      };
      setMessages((prev) => [...prev, modelMsg]);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'حدث خطأ أثناء الاتصال بالمساعد الذكي.'
      );
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void askQuestion(input);
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-16 bg-white border border-slate-200 rounded-xl animate-pulse" />
        <div className="h-96 bg-white border border-slate-200 rounded-xl animate-pulse" />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">
            المساعد الذكي والمحادثة الصوتية
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            اسأل كتابةً أو تحدث مباشرةً بالصوت للاستعلام عن حضور اليوم، الغائبين، ونقص المحاضرات من واقع السجلات.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="inline-flex bg-white border border-slate-200 rounded-lg p-1">
            <button
              type="button"
              onClick={() => setMode('text')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                mode === 'text'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <MessageSquare className="w-3.5 h-3.5" />
              محادثة نصية
            </button>
            <button
              type="button"
              onClick={() => setMode('voice')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                mode === 'voice'
                  ? 'bg-teal-700 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Mic className="w-3.5 h-3.5" />
              محادثة صوتية
            </button>
          </div>

          {mode === 'text' && messages.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setMessages([]);
                setError(null);
              }}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              محادثة جديدة
            </button>
          )}
        </div>
      </div>

      {sessions.length === 0 && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="text-sm text-slate-700">
            لا توجد جلسات حضور محفوظة في حسابك حتى الآن. امسح ورقة حضور أولاً ليتمكن المساعد من تحليل بياناتك بدقة.
          </div>
          <button
            type="button"
            onClick={onNavigateToScan}
            className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 whitespace-nowrap shrink-0"
          >
            مسح ورقة حضور
          </button>
        </div>
      )}

      {mode === 'voice' ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col min-h-[520px] max-h-[calc(100vh-220px)]">
          {/* Voice Control Header */}
          <div className="p-5 border-b border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div
                className={`w-11 h-11 rounded-xl flex items-center justify-center border shrink-0 ${
                  voiceStatus === 'connected'
                    ? 'bg-teal-700 text-white border-teal-700'
                    : 'bg-white text-slate-700 border-slate-200'
                }`}
              >
                {voiceStatus === 'connecting' ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : isModelSpeaking ? (
                  <Volume2 className="w-5 h-5" />
                ) : (
                  <Mic className="w-5 h-5" />
                )}
              </div>
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  {voiceStatus === 'connected'
                    ? isModelSpeaking
                      ? 'المساعد يتحدث الآن...'
                      : isMuted
                      ? 'الميكروفون مكتوم مؤقتاً'
                      : 'المحادثة الصوتية نشطة — تفضل بالكلام'
                    : voiceStatus === 'connecting'
                    ? 'جاري تهيئة الاتصال الصوتي المباشر...'
                    : 'المحادثة الصوتية المباشرة حول سجلات الحضور'}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                  متصل ببيانات {sessions.length} جلسة و {records.length} سجل طالب
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {voiceStatus === 'connected' ? (
                <>
                  <button
                    type="button"
                    onClick={() => setIsMuted((prev) => !prev)}
                    className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                      isMuted
                        ? 'bg-amber-50 border-amber-300 text-amber-900'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {isMuted ? (
                      <>
                        <MicOff className="w-4 h-4" />
                        إلغاء الكتم
                      </>
                    ) : (
                      <>
                        <Mic className="w-4 h-4" />
                        كتم المايك
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={stopVoiceSession}
                    className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-red-700 rounded-lg hover:bg-red-800 transition-colors whitespace-nowrap shrink-0"
                  >
                    <PhoneOff className="w-4 h-4" />
                    إنهاء المحادثة
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={voiceStatus === 'connecting'}
                  onClick={() => void startVoiceSession()}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  {voiceStatus === 'connecting' ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      جاري الاتصال...
                    </>
                  ) : (
                    <>
                      <Mic className="w-4 h-4" />
                      بدء المحادثة الصوتية
                    </>
                  )}
                </button>
              )}
            </div>
          </div>

          {/* Live Transcripts */}
          <div className="flex-1 overflow-y-auto p-5 space-y-3">
            {voiceError && (
              <div className="bg-red-50 border border-red-200 text-red-900 rounded-lg px-4 py-3 text-xs font-medium">
                {voiceError}
              </div>
            )}

            {transcripts.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center py-12 space-y-3">
                <div className="w-12 h-12 rounded-xl bg-teal-50 text-teal-700 border border-teal-100 flex items-center justify-center">
                  <Mic className="w-5 h-5" />
                </div>
                <div className="max-w-md space-y-1.5">
                  <h3 className="text-sm font-bold text-slate-900">
                    تحدث مباشرةً مع المساعد الذكي
                  </h3>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    اضغط «بدء المحادثة الصوتية» واسأل بصوتك مثل: «كم عدد الحضور اليوم؟» أو «من هم الطلبة الأكثر غياباً؟» وستسمع الإجابة الصوتية مع نص المحادثة هنا.
                  </p>
                </div>
              </div>
            ) : (
              transcripts.map((entry) => (
                <div key={entry.id} className="flex items-start gap-3">
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 border ${
                      entry.role === 'user'
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-teal-50 text-teal-700 border-teal-200'
                    }`}
                  >
                    {entry.role === 'user' ? (
                      <UserIcon className="w-4 h-4" />
                    ) : (
                      <Bot className="w-4 h-4" />
                    )}
                  </div>
                  <div
                    className={`flex-1 rounded-xl px-4 py-2.5 text-sm leading-relaxed ${
                      entry.role === 'user'
                        ? 'bg-slate-50 border border-slate-200 text-slate-900 font-medium'
                        : 'bg-white border border-slate-200 text-slate-800'
                    }`}
                  >
                    {entry.text}
                  </div>
                </div>
              ))
            )}
            <div ref={voiceTranscriptEndRef} />
          </div>

          {transcripts.length > 0 && (
            <div className="px-5 py-3 border-t border-slate-100 bg-slate-50/50 flex justify-end">
              <button
                type="button"
                onClick={() => setTranscripts([])}
                className="text-xs font-semibold text-slate-600 hover:text-slate-900"
              >
                مسح سجل النص الصوتي
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl flex flex-col min-h-[540px] max-h-[calc(100vh-220px)] overflow-hidden">
          {/* Quick Questions Bar */}
          <div className="p-4 border-b border-slate-100 bg-slate-50/70 space-y-2.5">
            <div className="text-xs font-semibold text-slate-600">
              أسئلة سريعة مقترحة
            </div>
            <div className="flex flex-wrap gap-2">
              {SUGGESTED_QUESTIONS.map((q) => (
                <button
                  key={q}
                  type="button"
                  disabled={sending}
                  onClick={() => void askQuestion(q)}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:border-teal-600 hover:text-teal-800 disabled:opacity-50 transition-colors text-right"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>

          {/* Messages Area */}
          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            {messages.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center py-10 space-y-3">
                <div className="w-11 h-11 rounded-xl bg-teal-50 text-teal-700 border border-teal-100 flex items-center justify-center">
                  <Bot className="w-5 h-5" />
                </div>
                <div className="space-y-1 max-w-md">
                  <h2 className="text-sm font-bold text-slate-900">
                    جاهز للإجابة عن أسئلتك
                  </h2>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    اختر أحد الأسئلة السريعة أعلاه أو اكتب سؤالك في الأسفل، مثل: «كم عدد الحضور اليوم؟» أو «من هم الطلبة المتغيبون عن مادة هندسة البرمجيات؟».
                  </p>
                </div>
                <div className="text-xs text-slate-500 tabular-nums pt-2">
                  البيانات المتاحة للتحليل: {sessions.length} جلسة · {records.length} سجل طالب
                </div>
              </div>
            ) : (
              messages.map((msg) => (
                <div key={msg.id} className="flex items-start gap-3 justify-start">
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 border ${
                      msg.role === 'user'
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-teal-50 text-teal-700 border-teal-200'
                    }`}
                  >
                    {msg.role === 'user' ? (
                      <UserIcon className="w-4 h-4" />
                    ) : (
                      <Bot className="w-4 h-4" />
                    )}
                  </div>

                  <div
                    className={`flex-1 rounded-xl px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap ${
                      msg.role === 'user'
                        ? 'bg-slate-50 border border-slate-200 text-slate-900 font-medium'
                        : 'bg-white border border-slate-200 text-slate-800'
                    }`}
                  >
                    {msg.text}
                  </div>
                </div>
              ))
            )}

            {sending && (
              <div className="flex items-start gap-3">
                <div className="w-8 h-8 rounded-lg bg-teal-50 text-teal-700 border border-teal-200 flex items-center justify-center shrink-0">
                  <Loader2 className="w-4 h-4 animate-spin" />
                </div>
                <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 text-xs text-slate-500">
                  جاري فحص سجلات الحضور وإعداد الإجابة...
                </div>
              </div>
            )}

            {error && (
              <div className="bg-red-50 border border-red-200 text-red-800 rounded-xl px-4 py-3 text-xs font-medium">
                {error}
              </div>
            )}

            <div ref={listEndRef} />
          </div>

          {/* Input Form */}
          <form
            onSubmit={handleSubmit}
            className="p-4 border-t border-slate-200 bg-white flex items-center gap-3"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="اكتب سؤالك هنا... مثلاً: كم الحضور اليوم؟ أو كم طالب غائب؟"
              className="flex-1 px-4 py-2.5 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-teal-600"
            />
            <button
              type="submit"
              disabled={!input.trim() || sending}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              {sending ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Send className="w-4 h-4" />
              )}
              إرسال
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
