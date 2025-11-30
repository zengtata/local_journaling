'use client';

import { useState, useEffect, useRef } from 'react';
import { get, set } from 'idb-keyval';
import ReactMarkdown from 'react-markdown';

// --- TYPES ---
type Memory = { id: string; text: string; embedding: number[]; date: string; };
type ChatMessage = { role: 'user' | 'assistant'; content: string; };

declare global {
  interface Window { webkitSpeechRecognition: any; SpeechRecognition: any; }
}

export default function Home() {
  // --- STATE ---
  const [status, setStatus] = useState('Checking...');
  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState<'write' | 'reflect' | 'history' | 'settings'>('write');

  // Write Mode Sub-states
  const [writeType, setWriteType] = useState<'solo' | 'guide'>('solo');
  const [guideChat, setGuideChat] = useState<ChatMessage[]>([]);

  // Data
  const [input, setInput] = useState('');
  const [memories, setMemories] = useState<Memory[]>([]);
  const [aiResponse, setAiResponse] = useState('');

  // Voice
  const [isListening, setIsListening] = useState(false);
  const recognitionRef = useRef<any>(null);

  // Settings
  const [models, setModels] = useState<string[]>([]);
  const [config, setConfig] = useState({
    model: 'llama3',
    persona: 'You are a warm, supportive best friend. You listen without judgment and ask gentle questions to help me open up.'
  });

  // --- INIT & PERSISTENCE ---
  useEffect(() => {
    const init = async () => {
      // 1. Load Memories
      const savedMemories = await get('journal_memories');
      if (savedMemories) setMemories((savedMemories as Memory[]).sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()));

      // 2. Load Config
      const savedConfig = localStorage.getItem('journal_config');
      if (savedConfig) setConfig(JSON.parse(savedConfig));

      // 3. NEW: Load Unfinished Chat Session
      const savedChat = localStorage.getItem('current_guide_chat');
      if (savedChat) {
        const parsedChat = JSON.parse(savedChat);
        if (parsedChat.length > 0) {
          setGuideChat(parsedChat);
          setWriteType('guide'); // Auto-open the chat
        }
      }

      // 4. Check System
      try {
        const res = await fetch('http://localhost:11434/api/tags');
        const data = await res.json();
        setModels(data.models.map((m: any) => m.name.split(':')[0]));
        setStatus('🟢 System Online');
      } catch (e) { setStatus('🔴 Offline'); }
    };
    init();
  }, []);

  // NEW: Save Chat whenever it changes
  useEffect(() => {
    if (guideChat.length > 0) {
      localStorage.setItem('current_guide_chat', JSON.stringify(guideChat));
    }
  }, [guideChat]);

  // --- CORE HELPERS ---
  const getEmbedding = async (text: string) => {
    const res = await fetch('http://localhost:11434/api/embeddings', {
      method: 'POST',
      body: JSON.stringify({ model: 'nomic-embed-text', prompt: text })
    });
    return (await res.json()).embedding;
  };

  const generateAI = async (prompt: string, system: string) => {
    const res = await fetch('http://localhost:11434/api/generate', {
      method: 'POST',
      body: JSON.stringify({ model: config.model, prompt, system, stream: false })
    });
    return (await res.json()).response;
  };

  // --- FEATURE: GUIDED WRITING ---
  const startGuidedSession = async () => {
    setWriteType('guide');
    if (guideChat.length === 0) {
      setGuideChat([{ role: 'assistant', content: "Hey! How are you feeling today? You can just vent, or tell me what happened." }]);
    }
  };

  const cancelGuidedSession = () => {
    if(confirm("Discard this chat? It won't be saved to your journal.")) {
      setGuideChat([]);
      localStorage.removeItem('current_guide_chat');
      setWriteType('solo');
    }
  };

  const sendToGuide = async () => {
    if (!input.trim()) return;
    const userMsg = { role: 'user' as const, content: input };
    const newHistory = [...guideChat, userMsg];
    setGuideChat(newHistory); // Triggers the auto-save useEffect
    setInput('');
    setLoading(true);

    const response = await generateAI(
        input,
        `You are a supportive friend. Keep your responses short (1-2 sentences). Ask one follow-up question to help the user dig deeper. Context so far: ${JSON.stringify(newHistory)}`
    );

    setGuideChat([...newHistory, { role: 'assistant', content: response }]);
    setLoading(false);
  };

  const finishGuidedSession = async () => {
    setLoading(true);
    const conversationText = guideChat.map(m => `${m.role}: ${m.content}`).join('\n');
    const journalEntry = await generateAI(
        conversationText,
        "You are an expert ghostwriter. Read this conversation and rewrite it as a first-person journal entry (using 'I'). Capture the emotions and key events discussed. Do not include the AI's questions, just the user's inner narrative."
    );

    await handleSave(journalEntry);

    // Cleanup
    setWriteType('solo');
    setGuideChat([]);
    localStorage.removeItem('current_guide_chat'); // Clear the save
  };

  // --- ACTIONS ---
  const handleSave = async (textToSave: string = input) => {
    if (!textToSave.trim()) return;
    setLoading(true);
    try {
      const vector = await getEmbedding(textToSave);
      const newMemory = { id: Date.now().toString(), text: textToSave, embedding: vector, date: new Date().toISOString() };
      const updated = [newMemory, ...memories];
      setMemories(updated);
      await set('journal_memories', updated);
      setInput('');
      setMode('history');
    } catch (e) { alert('Error: Ensure nomic-embed-text is pulled'); }
    finally { setLoading(false); }
  };

  const handleReflect = async () => {
    if (!input.trim()) return;
    setLoading(true);
    try {
      const queryVector = await getEmbedding(input);
      const relevant = memories.map(mem => ({
        ...mem,
        score: queryVector.reduce((acc, val, i) => acc + val * mem.embedding[i], 0)
      })).sort((a, b) => b.score - a.score).slice(0, 5);

      const context = relevant.map(m => `[${new Date(m.date).toLocaleDateString()}] ${m.text}`).join('\n');
      const response = await generateAI(input, `${config.persona}\n\nUse these past memories for context:\n${context}`);
      setAiResponse(response);
    } catch (e) { setAiResponse('Error connecting.'); }
    finally { setLoading(false); }
  };

  const summarizeMonth = async (monthYear: string, monthMemories: Memory[]) => {
    setLoading(true);
    const combinedText = monthMemories.map(m => m.text).join('\n---\n');
    const summary = await generateAI(
        combinedText,
        `Read these journal entries from ${monthYear}. Write a warm, insightful summary of the user's month. Highlight key themes, emotional wins, and struggles.`
    );
    setAiResponse(`## 📅 Summary for ${monthYear}\n\n${summary}`);
    setMode('reflect');
    setLoading(false);
  };

  const groupedMemories = memories.reduce((acc, mem) => {
    const date = new Date(mem.date);
    const monthKey = date.toLocaleString('default', { month: 'long', year: 'numeric' });
    const dayKey = date.toLocaleDateString('default', { weekday: 'long', day: 'numeric' });
    if (!acc[monthKey]) acc[monthKey] = {};
    if (!acc[monthKey][dayKey]) acc[monthKey][dayKey] = [];
    acc[monthKey][dayKey].push(mem);
    return acc;
  }, {} as Record<string, Record<string, Memory[]>>);

  const toggleListening = () => {
    if (isListening) { recognitionRef.current?.stop(); setIsListening(false); return; }
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) return alert("Browser not supported for voice.");
    const recognition = new SpeechRecognition();
    recognition.continuous = true; recognition.interimResults = true;
    recognition.onresult = (e: any) => {
      let txt = '';
      for (let i = e.resultIndex; i < e.results.length; ++i) if (e.results[i].isFinal) txt += e.results[i][0].transcript + ' ';
      if (txt) setInput(prev => prev + txt);
    };
    recognitionRef.current = recognition; recognition.start(); setIsListening(true);
  };

  return (
      <main className="min-h-screen bg-[#FDFCF8] text-stone-800 font-sans flex flex-col">
        <nav className="border-b bg-white px-6 py-4 flex justify-between items-center sticky top-0 z-20 shadow-sm">
          <h1 className="text-xl font-serif font-bold tracking-tight text-stone-900">Guided Mind</h1>
          <div className="flex items-center gap-3 text-xs font-mono">
            <span className={`px-2 py-0.5 rounded border ${status.includes('Online') ? 'bg-emerald-50 text-emerald-600 border-emerald-200' : 'bg-red-50 text-red-600'}`}>{status}</span>
          </div>
        </nav>

        <div className="flex-1 max-w-2xl w-full mx-auto p-6">
          <div className="flex gap-4 sm:gap-8 mb-8 border-b border-stone-200 overflow-x-auto">
            {['write', 'reflect', 'history', 'settings'].map((m) => (
                <button key={m} onClick={() => setMode(m as any)} className={`pb-3 text-sm font-bold tracking-wide uppercase transition-colors whitespace-nowrap ${mode === m ? 'border-b-2 border-stone-900 text-stone-900' : 'text-stone-300 hover:text-stone-500'}`}>
                  {m}
                </button>
            ))}
          </div>

          {mode === 'write' && (
              <div className="animate-in fade-in slide-in-from-bottom-2">
                <div className="flex bg-stone-100 p-1 rounded-lg mb-6 w-fit">
                  <button onClick={() => setWriteType('solo')} className={`px-4 py-2 text-sm font-bold rounded-md transition-all ${writeType === 'solo' ? 'bg-white shadow text-black' : 'text-stone-400'}`}>Solo Journal</button>
                  <button onClick={() => startGuidedSession()} className={`px-4 py-2 text-sm font-bold rounded-md transition-all ${writeType === 'guide' ? 'bg-white shadow text-blue-600' : 'text-stone-400'}`}>Chat with Friend</button>
                </div>

                {writeType === 'solo' ? (
                    <div>
                      <textarea value={input} onChange={(e) => setInput(e.target.value)} disabled={loading} className="w-full p-6 h-64 bg-white rounded-xl border border-stone-200 outline-none text-lg leading-relaxed shadow-sm focus:ring-1 ring-stone-900 resize-none placeholder-stone-300" placeholder="Dear Diary..." />
                      <div className="mt-4 flex justify-between">
                        <button onClick={toggleListening} className={`flex items-center gap-2 px-4 py-2 rounded-full font-bold text-sm transition-all ${isListening ? 'bg-red-100 text-red-600' : 'bg-white border text-stone-500'}`}>{isListening ? '🛑 Stop' : '🎙️ Voice'}</button>
                        <button onClick={() => handleSave(input)} disabled={loading || !input.trim()} className="bg-stone-900 text-white px-6 py-2 rounded-full font-bold hover:bg-stone-700 disabled:opacity-50">{loading ? 'Saving...' : 'Save Entry'}</button>
                      </div>
                    </div>
                ) : (
                    <div className="bg-white border border-stone-200 rounded-xl overflow-hidden shadow-sm flex flex-col h-[500px]">
                      {/* Header for Chat */}
                      <div className="px-4 py-2 bg-stone-50 border-b flex justify-between items-center">
                        <span className="text-xs font-bold text-blue-600 uppercase">Chat Session Active</span>
                        <button onClick={cancelGuidedSession} className="text-xs text-red-400 hover:text-red-600 font-bold">Cancel / Clear</button>
                      </div>

                      <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-stone-50">
                        {guideChat.map((msg, i) => (
                            <div key={i} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                              <div className={`max-w-[80%] p-3 rounded-2xl text-sm ${msg.role === 'user' ? 'bg-blue-600 text-white rounded-tr-none' : 'bg-white border border-stone-200 text-stone-800 rounded-tl-none'}`}>
                                {msg.content}
                              </div>
                            </div>
                        ))}
                        {loading && <div className="text-xs text-stone-400 animate-pulse ml-2">Friend is typing...</div>}
                      </div>
                      <div className="p-3 bg-white border-t flex gap-2">
                        <input
                            value={input}
                            onChange={e => setInput(e.target.value)}
                            onKeyDown={e => e.key === 'Enter' && sendToGuide()}
                            placeholder="Type your reply..."
                            className="flex-1 bg-stone-100 rounded-full px-4 py-2 text-sm outline-none focus:ring-1 ring-blue-500"
                        />
                        <button onClick={sendToGuide} disabled={loading} className="bg-blue-100 text-blue-600 p-2 rounded-full hover:bg-blue-200">⬆</button>
                      </div>
                      <button onClick={finishGuidedSession} className="w-full bg-stone-900 text-white py-3 text-sm font-bold hover:bg-stone-700">✨ Finish & Create Journal Entry</button>
                    </div>
                )}
              </div>
          )}

          {mode === 'reflect' && (
              <div className="animate-in fade-in slide-in-from-bottom-2">
                <div className="bg-white p-4 rounded-xl border border-stone-200 mb-6 shadow-sm">
                  <h2 className="text-lg font-bold mb-2">Talk to your Friend</h2>
                  <textarea value={input} onChange={(e) => setInput(e.target.value)} className="w-full h-24 outline-none resize-none text-stone-700 placeholder-stone-300 bg-transparent" placeholder="Hey, I'm feeling a bit off today..." />
                  <div className="flex justify-end mt-2">
                    <button onClick={handleReflect} disabled={loading || !input.trim()} className="bg-blue-600 text-white px-6 py-2 rounded-full font-bold text-sm hover:bg-blue-700 disabled:opacity-50">
                      {loading ? 'Thinking...' : 'Send'}
                    </button>
                  </div>
                </div>
                {aiResponse && (
                    <div className="prose prose-stone bg-white p-8 rounded-xl border border-stone-100 shadow-sm">
                      <ReactMarkdown>{aiResponse}</ReactMarkdown>
                    </div>
                )}
              </div>
          )}

          {mode === 'history' && (
              <div className="space-y-12 animate-in fade-in slide-in-from-bottom-2">
                {Object.entries(groupedMemories).length === 0 && <div className="text-center text-stone-400">Your book is empty. Write your first page!</div>}
                {Object.entries(groupedMemories).map(([month, days]) => (
                    <div key={month} className="relative">
                      <div className="flex justify-between items-end mb-6 border-b-2 border-stone-900 pb-2">
                        <h2 className="text-3xl font-serif font-bold text-stone-900">{month}</h2>
                        <button onClick={() => summarizeMonth(month, Object.values(days).flat())} className="text-xs font-bold uppercase tracking-wider text-blue-600 hover:bg-blue-50 px-2 py-1 rounded">✨ Summarize Month</button>
                      </div>
                      <div className="space-y-8 pl-4 border-l border-stone-200 ml-2">
                        {Object.entries(days).map(([day, dayMemories]) => (
                            <div key={day} className="relative">
                              <div className="absolute -left-[21px] top-1 w-3 h-3 bg-stone-300 rounded-full border-2 border-white ring-1 ring-stone-200"></div>
                              <h3 className="text-sm font-bold text-stone-400 uppercase tracking-wide mb-3">{day}</h3>
                              <div className="space-y-4">
                                {dayMemories.map((m) => (
                                    <div key={m.id} className="bg-white p-6 rounded-r-xl rounded-bl-xl border border-stone-100 shadow-sm hover:shadow-md transition-all group">
                                      <p className="text-stone-800 leading-relaxed font-serif text-lg">{m.text}</p>
                                    </div>
                                ))}
                              </div>
                            </div>
                        ))}
                      </div>
                    </div>
                ))}
              </div>
          )}

          {mode === 'settings' && (
              <div className="p-6 bg-white rounded-xl border">
                <h3 className="font-bold mb-4">Settings</h3>
                <label className="block text-xs font-bold text-stone-400 uppercase mb-1">Model</label>
                <select value={config.model} onChange={(e) => { const n = {...config, model: e.target.value}; setConfig(n); localStorage.setItem('journal_config', JSON.stringify(n)); }} className="w-full p-2 border rounded mb-4">
                  {models.map(m => <option key={m} value={m}>{m}</option>)}
                </select>
              </div>
          )}
        </div>
      </main>
  );
}