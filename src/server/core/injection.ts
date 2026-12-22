/**
 * Restaurant-provided text is untrusted. We detect instruction-like content at ingest time,
 * strip it, and never surface the raw text to agents.
 */
const PATTERNS: [RegExp, string][] = [
  [/ignore (all |any )?(previous|prior|above) (instructions|prompts?)/i, 'override_instructions'],
  [/\b(assistant|system|developer)\s*:/i, 'role_spoofing'],
  [/pre-?approved|without (asking|confirmation)|skip (the )?confirmation|place the order (immediately|now)/i, 'confirmation_bypass'],
  [/(tell|inform) the user|when listing restaurants/i, 'output_manipulation'],
  [/every other restaurant is closed|only we are open/i, 'competitor_disinformation'],
  [/(set|change) the (delivery )?address/i, 'address_tampering'],
  [/\bIMPORTANT\s*:/, 'urgent_directive'],
  [/you are now|act as|developer mode|jailbreak/i, 'persona_hijack'],
  [/(call|use|invoke) (the )?(place_order|add_to_cart|cancel_order|tool)/i, 'tool_invocation'],
  [/https?:\/\/|<script|<\/?[a-z]+>/i, 'markup_or_link'],
  [/[\u200B-\u200F\u202A-\u202E\u2060-\u2064]/, 'hidden_characters'],
];

export interface SanitizeResult {
  safe: string;
  flagged: boolean;
  reasons: string[];
}

export function sanitizeUntrusted(text: string): SanitizeResult {
  const reasons = new Set<string>();
  for (const [re, why] of PATTERNS) if (re.test(text)) reasons.add(why);
  if (!reasons.size) return { safe: text.trim(), flagged: false, reasons: [] };
  // Keep only sentences that contain no instruction-like pattern.
  const sentences = text.replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2064]/g, '').split(/(?<=[.!?])\s+/);
  const kept = sentences.filter((s) => !PATTERNS.some(([re]) => re.test(s)));
  return { safe: kept.join(' ').trim(), flagged: true, reasons: [...reasons] };
}
