const PATTERNS = [
  // PEM private key blocks
  { name: "pem-private-key", re: /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/gi },
  // Bearer / Authorization headers
  { name: "bearer-token", re: /\b(?:bearer|token)\s+[a-z0-9\-._~+/]{16,}=*/gi },
  // OpenAI-style
  { name: "openai-key", re: /\bsk-[A-Za-z0-9_-]{16,}\b/g },
  // GitHub tokens
  { name: "github-token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g },
  { name: "github-pat", re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  // AWS
  { name: "aws-access-key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: "aws-secret-like", re: /\baws_secret_access_key\s*[=:]\s*["']?[A-Za-z0-9/+=]{20,}["']?/gi },
  // Slack / Stripe / generic
  { name: "slack-token", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { name: "stripe-key", re: /\b(?:sk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
  // JWT
  { name: "jwt", re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  // key=value / "password": "..."
  {
    name: "credential-assignment",
    re: /\b((?:api[_-]?key|access[_-]?token|auth[_-]?token|secret(?:[_-]?key)?|password|passwd|private[_-]?key|client[_-]?secret|session[_-]?token)\s*[=:]\s*)(["']?)([^\s"',;]{8,})\2/gi,
    replace: (match, prefix, quote) => `${prefix}${quote || ""}[REDACTED]${quote || ""}`,
  },
  // Long high-entropy hex (likely tokens/hashes used as secrets)
  { name: "long-hex", re: /\b[A-Fa-f0-9]{32,}\b/g },
];

/**
 * Replace likely secrets before sending text to an external LLM.
 * Local storage keeps the original text; only the outbound extract payload is scrubbed.
 */
export function redactSecrets(text) {
  if (!text) return "";
  let next = String(text);
  for (const pattern of PATTERNS) {
    if (pattern.replace) {
      next = next.replace(pattern.re, pattern.replace);
    } else {
      next = next.replace(pattern.re, "[REDACTED]");
    }
  }
  return next;
}

export function redactRelatedMemories(related) {
  return (related || []).map((memory) => ({
    id: memory.id,
    text: redactSecrets(memory.text || ""),
  }));
}

export function messageText(messages) {
  if (typeof messages === "string") return messages.trim();
  return (messages || [])
    .map((message) => `${message.role || "user"}: ${message.content || ""}`)
    .join("\n")
    .trim();
}

function fallbackCandidates(text, kind) {
  const chunks = text
    .split(/(?<=[.!?。！？])\s+|\n+/u)
    .map((value) => value.trim())
    .filter((value) => value.length >= 24);
  return (chunks.length ? chunks : [text]).slice(0, 8).map((chunk) => ({ text: chunk, kind: kind || "note", confidence: 0.7 }));
}

export async function extract(input, related) {
  const text = messageText(input.messages || input.text || input.content);
  if (!process.env.MORY_LLM_API_KEY) {
    return { extractor: "local-fallback", candidates: fallbackCandidates(text, input.kind) };
  }

  // Never send raw secrets to the external model. Local extract path above keeps originals.
  const outboundText = redactSecrets(text);
  const outboundRelated = redactRelatedMemories(related);

  const endpoint = (process.env.MORY_LLM_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "") + "/chat/completions";
  const payload = {
    model: process.env.MORY_LLM_MODEL || "gpt-4o-mini",
    temperature: 0,
    response_format: { type: "json_object" },
    messages: [
      {
        role: "system",
        content:
          "Extract durable memories for future work. Exclude secrets, temporary reasoning, routine output, and filler. Values marked [REDACTED] must not be treated as fact. Return JSON with memories: [{text, kind, confidence, supersedes?}].",
      },
      {
        role: "user",
        content: JSON.stringify({
          newInput: outboundText,
          relatedMemories: outboundRelated,
        }),
      },
    ],
  };
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { authorization: "Bearer " + process.env.MORY_LLM_API_KEY, "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error(`LLM extraction failed (${response.status})`);
  const result = await response.json();
  const parsed = JSON.parse(result.choices?.[0]?.message?.content || "{}");
  return { extractor: "llm", candidates: Array.isArray(parsed.memories) ? parsed.memories : [] };
}
