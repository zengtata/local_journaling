'use client';

import { useState, useEffect } from 'react';

// --- THE MEMORY ENGINE (RAG) ---
// Simple vector storage logic inside the component for MVP simplicity

type Memory = {
  id: string;
  text: string;
  embedding: number[];
  date: string;
};

export default function Home() {
  const [status, setStatus] = useState('Checking connection...');
  const [loading, setLoading] = useState(false);

  // Journaling State
  const [entry, setEntry] = useState('');
  const [memories, setMemories] = useState<Memory[]>([]);
  const [chatResponse, setChatResponse] = useState('');

  // 1. Load memories from browser storage on startup
  useEffect(() => {
    const saved = localStorage.getItem('journal_memories');
    if (saved) setMemories(JSON.parse(saved));
    checkConnection();
  }, []);

  // 2. Check Connection
  const checkConnection = async () => {
    try {
      const res = await fetch('http://localhost:11434/api/tags');
      if (res.ok) setStatus('🟢 Online: Brain & Memory Ready');
      else setStatus('🔴 Error: Ollama connection refused');
    } catch (e) {
      setStatus('🔴 Offline: Is Ollama running?');
    }
  };

  // 3. GENERATE EMBEDDING (Text -> Numbers)
  const getEmbedding = async (text: string) => {
    const res = await fetch('http://localhost:11434/api/embeddings', {
      method: 'POST',
      body: JSON.stringify({
        model: 'nomic-embed-text', // The specialist model
        prompt: text
      })
    });
    const data = await res.json();
    return data.embedding;
  };

  // 4. COSINE SIMILARITY (The Search Math)
  const cosineSimilarity = (vecA: number[], vecB: number[]) => {
    const dotProduct = vecA.reduce((acc, val, i) => acc + val * vecB[i], 0);
    const magA = Math.sqrt(vecA.reduce((acc, val) => acc + val * val, 0));
    const magB = Math.sqrt(vecB.reduce((acc, val) => acc + val * val, 0));
    return dotProduct / (magA * magB);
  };

  // 5. SAVE ENTRY (The "Write" Action)
  const handleSave = async () => {
    if (!entry) return;
    setLoading(true);

    try {
      // A. Generate embedding for this new entry
      const vector = await getEmbedding(entry);

      // B. Create memory object
      const newMemory: Memory = {
        id: Date.now().toString(),
        text: entry,
        embedding: vector,
        date: new Date().toLocaleDateString()
      };

      // C. Save to State & LocalStorage
      const updated = [...memories, newMemory];
      setMemories(updated);
      localStorage.setItem('journal_memories', JSON.stringify(updated));
      setEntry(''); // Clear input
      alert('Entry saved to local memory!');
    } catch (e) {
      alert('Error saving. Did you pull "nomic-embed-text"?');
    } finally {
      setLoading(false);
    }
  };

  // 6. CHAT WITH MEMORY (The "RAG" Action)
  const handleChat = async () => {
    setLoading(true);
    setChatResponse('');

    try {
      // A. Turn user question into numbers
      const queryVector = await getEmbedding(entry); // Using the input box as the "question"

      // B. Search: Find most similar memories
      const relevant = memories.map(mem => ({
        ...mem,
        score: cosineSimilarity(queryVector, mem.embedding)
      }))
          .sort((a, b) => b.score - a.score) // Sort by best match
          .slice(0, 3); // Take top 3

      // C. Construct the "Smart Prompt"
      const contextText = relevant.map(m => ` - ${m.date}: ${m.text}`).join('\n');

      const systemPrompt = `
        You are a helpful therapeutic journal assistant.
        Use the user's past journal entries (Context) to answer their current thought.
        
        CONTEXT (PAST MEMORIES):
        ${contextText}
      `;

      // D. Send to Llama 3
      const res = await fetch('http://localhost:11434/api/generate', {
        method: 'POST',
        body: JSON.stringify({
          model: 'llama3',
          prompt: entry, // The user's current thought
          system: systemPrompt,
          stream: false
        })
      });

      const data = await res.json();
      setChatResponse(data.response);
    } catch (e) {
      setChatResponse('Error generating response.');
    } finally {
      setLoading(false);
    }
  };

  return (
      <main className="min-h-screen p-12 font-sans max-w-3xl mx-auto bg-gray-50 text-gray-900">
        <div className="flex justify-between items-center mb-8">
          <h1 className="text-3xl font-bold">Guided Mind</h1>
          <span className="text-xs font-mono bg-white px-2 py-1 border rounded">{status}</span>
        </div>

        {/* Input Area */}
        <div className="bg-white p-6 rounded-xl shadow-sm border mb-6">
          <label className="block font-semibold mb-2">Write / Ask</label>
          <textarea
              value={entry}
              onChange={(e) => setEntry(e.target.value)}
              className="w-full p-3 border rounded-lg h-32 focus:ring-2 ring-blue-500 outline-none"
              placeholder="Write a journal entry OR ask a question about your past..."
          />

          <div className="flex gap-3 mt-4">
            <button
                onClick={handleSave}
                disabled={loading}
                className="px-6 py-2 bg-black text-white rounded-lg hover:bg-gray-800 disabled:opacity-50"
            >
              {loading ? 'Processing...' : 'Save Entry'}
            </button>

            <button
                onClick={handleChat}
                disabled={loading}
                className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
            >
              Reflect (RAG)
            </button>
          </div>
        </div>

        {/* AI Response Area */}
        {chatResponse && (
            <div className="bg-blue-50 border border-blue-100 p-6 rounded-xl mb-6">
              <h3 className="text-blue-900 font-bold mb-2">Analysis:</h3>
              <p className="text-blue-800 leading-relaxed">{chatResponse}</p>
            </div>
        )}

        {/* Debug: View Memory */}
        <div className="mt-12 border-t pt-8">
          <h3 className="font-bold text-gray-400 text-sm mb-4">LOCAL DATABASE ({memories.length} entries)</h3>
          <div className="grid gap-2">
            {memories.map((m) => (
                <div key={m.id} className="text-xs text-gray-500 bg-white p-2 border rounded truncate">
                  <span className="font-bold">{m.date}:</span> {m.text}
                </div>
            ))}
          </div>
        </div>
      </main>
  );
}