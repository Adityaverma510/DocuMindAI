const dropZone = document.getElementById('dropZone');
const pdfInput = document.getElementById('pdfInput');
const uploadStatus = document.getElementById('uploadStatus');
const docInfo = document.getElementById('docInfo');
const docName = document.getElementById('docName');
const docMeta = document.getElementById('docMeta');
const docPreview = document.getElementById('docPreview');
const changePdfBtn = document.getElementById('changePdfBtn');

const chatMessages = document.getElementById('chatMessages');
const emptyState = document.getElementById('emptyState');
const suggestions = document.getElementById('suggestions');
const clearChatBtn = document.getElementById('clearChatBtn');
const askForm = document.getElementById('askForm');
const questionInput = document.getElementById('questionInput');
const askBtn = document.getElementById('askBtn');

const settingsBtn = document.getElementById('settingsBtn');
const settingsPanel = document.getElementById('settingsPanel');
const modelSelect = document.getElementById('modelSelect');
const apiKeyInput = document.getElementById('apiKeyInput');

let currentDocId = null;
let chatHistory = [];
let isAsking = false;

const savedKey = localStorage.getItem('skypdf_groq_key') || '';
if (savedKey) {
  apiKeyInput.value = savedKey;
}

apiKeyInput.addEventListener('input', () => {
  localStorage.setItem('skypdf_groq_key', apiKeyInput.value.trim());
});

fetch('/api/health')
  .then((r) => r.json())
  .then((info) => {
    if (!info.hasEnvKey && !apiKeyInput.value.trim()) {
      settingsPanel.classList.remove('hidden');
      settingsBtn.setAttribute('aria-expanded', 'true');
    }
  })
  .catch(() => {});

settingsBtn.addEventListener('click', () => {
  const isHidden = settingsPanel.classList.toggle('hidden');
  settingsBtn.setAttribute('aria-expanded', String(!isHidden));
});

dropZone.addEventListener('click', () => pdfInput.click());
dropZone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    pdfInput.click();
  }
});

changePdfBtn.addEventListener('click', () => {
  pdfInput.value = '';
  pdfInput.click();
});

dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZone.classList.add('drag-over');
});

dropZone.addEventListener('dragleave', () => {
  dropZone.classList.remove('drag-over');
});

dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('drag-over');
  const file = e.dataTransfer?.files?.[0];
  if (file) handleFileUpload(file);
});

pdfInput.addEventListener('change', () => {
  const file = pdfInput.files?.[0];
  if (file) handleFileUpload(file);
});

clearChatBtn.addEventListener('click', () => {
  chatHistory = [];
  chatMessages.innerHTML = '';
  if (currentDocId) {
    appendSystemEmpty('PDF is ready. Ask any question below.');
  }
});

suggestions.addEventListener('click', (e) => {
  const btn = e.target.closest('.chip');
  if (!btn || !currentDocId || isAsking) return;
  questionInput.value = btn.dataset.q || '';
  askForm.requestSubmit();
});

askForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const question = questionInput.value.trim();
  if (!question || !currentDocId || isAsking) return;

  isAsking = true;
  askBtn.disabled = true;
  questionInput.value = '';

  removeEmptyState();
  appendMessage('user', question);
  const thinkingEl = appendMessage('assistant', 'Thinking...');

  try {
    const res = await fetch('/api/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        docId: currentDocId,
        question,
        history: chatHistory,
        model: modelSelect.value,
        apiKey: apiKeyInput.value.trim() || undefined,
      }),
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Failed to get an answer.');
    }

    thinkingEl.innerHTML = formatAnswer(data.answer);
    chatHistory.push({ role: 'user', content: question });
    chatHistory.push({ role: 'assistant', content: data.answer });
  } catch (err) {
    thinkingEl.classList.add('error');
    thinkingEl.textContent = err.message || 'Something went wrong.';
  } finally {
    isAsking = false;
    askBtn.disabled = false;
    questionInput.focus();
    chatMessages.scrollTop = chatMessages.scrollHeight;
  }
});

async function handleFileUpload(file) {
  if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
    showStatus('Please choose a valid .pdf file.', true);
    return;
  }

  showStatus(`Uploading and reading "${file.name}"...`, false);

  const formData = new FormData();
  formData.append('pdf', file);

  try {
    const res = await fetch('/api/upload', {
      method: 'POST',
      body: formData,
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Failed to upload PDF.');
    }

    currentDocId = data.docId;
    chatHistory = [];

    hideStatus();
    dropZone.classList.add('hidden');
    docInfo.classList.remove('hidden');

    docName.textContent = data.filename;
    docMeta.textContent = `${data.pageCount} page${data.pageCount === 1 ? '' : 's'} • ${data.charCount.toLocaleString()} characters`;
    docPreview.textContent = data.preview + (data.charCount > 320 ? '...' : '');

    questionInput.disabled = false;
    questionInput.placeholder = `Ask a question about ${data.filename}...`;
    askBtn.disabled = false;
    suggestions.classList.remove('hidden');
    clearChatBtn.classList.remove('hidden');

    chatMessages.innerHTML = '';
    appendSystemEmpty(`"${data.filename}" loaded. Ask anything about it or pick a quick prompt below.`);
    questionInput.focus();
  } catch (err) {
    showStatus(err.message || 'Upload failed.', true);
  }
}

function showStatus(message, isError) {
  uploadStatus.textContent = message;
  uploadStatus.classList.remove('hidden');
  uploadStatus.classList.toggle('error', Boolean(isError));
}

function hideStatus() {
  uploadStatus.classList.add('hidden');
}

function removeEmptyState() {
  const existing = chatMessages.querySelector('.empty-state');
  if (existing) existing.remove();
}

function appendSystemEmpty(text) {
  const div = document.createElement('div');
  div.className = 'empty-state';
  const p = document.createElement('p');
  p.textContent = text;
  div.appendChild(p);
  chatMessages.appendChild(div);
}

function appendMessage(role, text) {
  const div = document.createElement('div');
  div.className = `msg ${role}`;
  if (role === 'assistant') {
    div.innerHTML = formatAnswer(text);
  } else {
    div.textContent = text;
  }
  chatMessages.appendChild(div);
  chatMessages.scrollTop = chatMessages.scrollHeight;
  return div;
}

function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatAnswer(raw) {
  const escaped = escapeHtml(raw);
  const lines = escaped.split('\n');
  let html = '';
  let inList = false;

  for (const line of lines) {
    const trimmed = line.trim();
    const bulletMatch = trimmed.match(/^[-*]\s+(.+)/);

    if (bulletMatch) {
      if (!inList) {
        html += '<ul>';
        inList = true;
      }
      html += `<li>${applyInlineFormatting(bulletMatch[1])}</li>`;
    } else {
      if (inList) {
        html += '</ul>';
        inList = false;
      }
      if (trimmed) {
        html += `<p>${applyInlineFormatting(trimmed)}</p>`;
      }
    }
  }

  if (inList) html += '</ul>';
  return html || `<p>${escaped}</p>`;
}

function applyInlineFormatting(text) {
  return text
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}
