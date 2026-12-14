require('dotenv').config();

const crypto = require('crypto');
const path = require('path');
const express = require('express');
const multer = require('multer');
const pdfParse = require('pdf-parse');

const app = express();
const PORT = process.env.PORT || 3000;
const DEFAULT_GROQ_MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-20b';
const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions';

// In-memory store for uploaded PDFs (keyed by docId)
const documents = new Map();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 }, // 20 MB max
  fileFilter: (_req, file, cb) => {
    const isPdf =
      file.mimetype === 'application/pdf' ||
      path.extname(file.originalname).toLowerCase() === '.pdf';
    if (!isPdf) {
      return cb(new Error('Only PDF files are supported.'));
    }
    cb(null, true);
  },
});

app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for', 'of',
  'with', 'by', 'from', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could',
  'should', 'may', 'might', 'can', 'this', 'that', 'these', 'those', 'it',
  'its', 'what', 'which', 'who', 'whom', 'where', 'when', 'why', 'how',
  'about', 'into', 'through', 'during', 'before', 'after', 'above', 'below',
  'between', 'pdf', 'document', 'file', 'page', 'tell', 'me', 'please',
]);

/**
 * Split document text into overlapping chunks for context retrieval.
 */
function chunkText(text, chunkSize = 1200, overlap = 150) {
  const cleaned = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!cleaned) return [];
  if (cleaned.length <= chunkSize) return [cleaned];

  const chunks = [];
  let start = 0;

  while (start < cleaned.length) {
    let end = Math.min(start + chunkSize, cleaned.length);
    if (end < cleaned.length) {
      const breakPoint = cleaned.lastIndexOf('\n', end);
      const spacePoint = cleaned.lastIndexOf(' ', end);
      if (breakPoint > start + chunkSize * 0.5) {
        end = breakPoint;
      } else if (spacePoint > start + chunkSize * 0.5) {
        end = spacePoint;
      }
    }

    const slice = cleaned.slice(start, end).trim();
    if (slice) chunks.push(slice);
    if (end >= cleaned.length) break;
    start = Math.max(end - overlap, start + 1);
  }

  return chunks;
}

/**
 * Extract meaningful lowercase query terms.
 */
function extractKeywords(query) {
  return query
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP_WORDS.has(w));
}

/**
 * Select the most relevant chunks for a question, up to maxChars.
 */
function selectRelevantContext(doc, question, maxChars = 7000) {
  if (doc.text.length <= maxChars) {
    return doc.text;
  }

  const keywords = extractKeywords(question);
  const scored = doc.chunks.map((chunk, index) => {
    const lower = chunk.toLowerCase();
    let score = 0;
    for (const kw of keywords) {
      let idx = lower.indexOf(kw);
      while (idx !== -1) {
        score += 1;
        idx = lower.indexOf(kw, idx + kw.length);
      }
    }
    // Slight boost to the opening chunk for summary/overview questions
    if (index === 0) score += 0.5;
    return { index, chunk, score };
  });

  scored.sort((a, b) => b.score - a.score || a.index - b.index);

  const chosen = [];
  let total = 0;
  for (const item of scored) {
    if (total + item.chunk.length > maxChars && chosen.length > 0) break;
    chosen.push(item);
    total += item.chunk.length;
  }

  chosen.sort((a, b) => a.index - b.index);
  return chosen.map((c) => `[Excerpt ${c.index + 1}]\n${c.chunk}`).join('\n\n---\n\n');
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    provider: 'groq',
    defaultModel: DEFAULT_GROQ_MODEL,
    hasEnvKey: Boolean(process.env.GROQ_API_KEY),
  });
});

app.post('/api/upload', upload.single('pdf'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Please select a PDF file to upload.' });
    }

    const parsed = await pdfParse(req.file.buffer);
    const text = (parsed.text || '').trim();

    if (!text) {
      return res.status(400).json({
        error: 'No readable text was found in this PDF (it may be a scanned image-only PDF).',
      });
    }

    const docId = crypto.randomUUID();
    const chunks = chunkText(text);

    documents.set(docId, {
      docId,
      filename: req.file.originalname,
      pageCount: parsed.numpages || 1,
      text,
      chunks,
      createdAt: Date.now(),
    });

    res.json({
      docId,
      filename: req.file.originalname,
      pageCount: parsed.numpages || 1,
      charCount: text.length,
      chunkCount: chunks.length,
      preview: text.slice(0, 320).replace(/\s+/g, ' ').trim(),
    });
  } catch (err) {
    console.error('PDF upload error:', err);
    res.status(500).json({ error: err.message || 'Failed to parse PDF file.' });
  }
});

app.post('/api/ask', async (req, res) => {
  try {
    const { docId, question, history = [], model, apiKey } = req.body || {};

    if (!docId || !documents.has(docId)) {
      return res.status(404).json({ error: 'PDF document not found. Please upload your PDF again.' });
    }

    const trimmedQuestion = typeof question === 'string' ? question.trim() : '';
    if (!trimmedQuestion) {
      return res.status(400).json({ error: 'Please enter a question.' });
    }

    const token = (typeof apiKey === 'string' && apiKey.trim()) || process.env.GROQ_API_KEY;
    if (!token) {
      return res.status(400).json({
        error: 'Groq API key is missing. Get a free key at https://console.groq.com/keys and paste it in "Model & Key".',
      });
    }

    const doc = documents.get(docId);
    const context = selectRelevantContext(doc, trimmedQuestion);
    const selectedModel = (typeof model === 'string' && model.trim()) || DEFAULT_GROQ_MODEL;

    const recentHistory = Array.isArray(history)
      ? history
          .slice(-6)
          .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
      : [];

    const messages = [
      {
        role: 'system',
        content: [
          'You are a helpful assistant that answers questions about an uploaded PDF document.',
          'Base your answers on the provided PDF content. If the answer is not present in the excerpts, say so clearly.',
          'Keep answers clear, accurate, and well-structured.',
          '',
          `Document: ${doc.filename} (${doc.pageCount} page${doc.pageCount === 1 ? '' : 's'})`,
          '--- PDF CONTENT ---',
          context,
          '--- END PDF CONTENT ---',
        ].join('\n'),
      },
      ...recentHistory,
      { role: 'user', content: trimmedQuestion },
    ];

    const groqResponse = await fetch(GROQ_CHAT_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: selectedModel,
        messages,
        max_tokens: 800,
        temperature: 0.3,
      }),
    });

    const data = await groqResponse.json().catch(() => ({}));

    if (!groqResponse.ok) {
      const rawMsg = data?.error?.message || data?.error || `Groq API returned status ${groqResponse.status}`;
      return res.status(groqResponse.status).json({ error: rawMsg });
    }

    const answer = data?.choices?.[0]?.message?.content?.trim();
    if (!answer) {
      return res.status(502).json({ error: 'No answer was returned by the Groq model.' });
    }

    res.json({ answer, model: selectedModel });
  } catch (err) {
    console.error('Ask error:', err);
    res.status(500).json({ error: err.message || 'Failed to get an answer from Groq.' });
  }
});

// Handle multer errors cleanly
app.use((err, _req, res, _next) => {
  if (err) {
    return res.status(400).json({ error: err.message || 'Invalid request.' });
  }
});

app.listen(PORT, () => {
  console.log(`PDF Q&A app running at http://localhost:${PORT}`);
});
