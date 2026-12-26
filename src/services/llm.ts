import type { TestQuestionType, DiagramLabel } from './db';
import { serializeDiagramData } from './db';
import {
  convertToWebP,
  cropWebPImageWithPadding,
  resolveImageToBase64,
  resolveReferenceDiagramPictureToBase64,
} from '../utils/image';
import { getSecureSecrets } from './secureStorage';
import { ensureCloudAIConsent } from './aiConsent';

export interface AIConfig {
  provider: 'gemini' | 'groq' | 'local';
  geminiKey: string;
  geminiModel: string;
  groqKey: string;
  groqModel: string;
  localUrl: string;
  localModel: string;
}

export type LLMTask = 'scan' | 'validate' | 'teach' | 'quiz' | 'test';

export function is503Error(error: any): boolean {
  if (!error) return false;
  const msg = typeof error === 'string' ? error : (error.message || String(error));
  return (
    msg.includes('503') ||
    msg.toLowerCase().includes('service unavailable') ||
    msg.toLowerCase().includes('overloaded') ||
    msg.toLowerCase().includes('high demand')
  );
}

export interface TaskAIConfig {
  provider: 'global' | 'gemini' | 'groq' | 'local';
  model: string;
  promptAddition?: string;
}

export interface LearningPersonality {
  id: string;
  name: string;
  description: string;
}

export interface GeneratedFlashcard {
  front: string;
  back: string;
  tags?: string;
  image_url?: string;
  front_image_url?: string;
  back_image_url?: string;
  diagram_data?: string | null;
}

export interface PdfGeneratedFlashcard extends GeneratedFlashcard {
  sourceTerm: string;
  sourceContext?: string;
  sourceMode?: 'document' | 'selection';
  sourcePage?: number;
}

export interface ValidationResult {
  score: number; // 0 to 100
  feedback: string;
}

export interface TeachingTurnResult {
  score: number;
  feedback: string;
  nextPrompt: string;
  shouldContinue: boolean;
}

export interface QuizQuestion {
  id: string;
  type: 'multiple-choice' | 'short-answer';
  question: string;
  options?: string[]; // for multiple choice
  correctAnswer: string; // index for MC, or text for short-answer
}

const DEFAULT_PERSONALITIES: LearningPersonality[] = [
  { id: 'child', name: 'Child', description: 'a curious child who needs simple, concrete examples and very clear explanations' },
  { id: 'high-school', name: 'High School Student', description: 'a motivated high school student who learns best with practical examples and straightforward language' },
  { id: 'university', name: 'University Student', description: 'a university student who appreciates precise terminology and clear conceptual links' },
  { id: 'professor', name: 'Professor', description: 'a professor who expects rigorous, technically accurate explanations with nuance' }
];

export function getAIConfig(): AIConfig {
  const providerRaw = localStorage.getItem('oxide_deck_ai_provider');
  const provider = providerRaw === 'grok' ? 'groq' : (providerRaw as any) || 'gemini';
  const secrets = getSecureSecrets();
  
  return {
    provider,
    geminiKey: secrets.geminiKey || '',
    geminiModel: localStorage.getItem('oxide_deck_gemini_model') || 'gemini-1.5-flash',
    groqKey: secrets.groqKey || '',
    groqModel: localStorage.getItem('oxide_deck_groq_model') || localStorage.getItem('oxide_deck_grok_model') || 'llama-3.3-70b-versatile',
    localUrl: localStorage.getItem('oxide_deck_local_url') || 'http://localhost:1234/v1',
    localModel: localStorage.getItem('oxide_deck_local_model') || 'lmstudio-model',
  };
}

export function getTaskAIConfig(task: LLMTask): TaskAIConfig {
  const provider = (localStorage.getItem(`oxide_deck_ai_provider_${task}`) as any) || 'global';
  const model = localStorage.getItem(`oxide_deck_model_${task}`) || '';
  const promptAddition = localStorage.getItem(`oxide_deck_prompt_addition_${task}`) || '';
  return { provider, model, promptAddition };
}

export function saveTaskAIConfig(task: LLMTask, config: TaskAIConfig): void {
  localStorage.setItem(`oxide_deck_ai_provider_${task}`, config.provider);
  localStorage.setItem(`oxide_deck_model_${task}`, config.model);
  localStorage.setItem(`oxide_deck_prompt_addition_${task}`, config.promptAddition || '');
}

export function getLearningPersonalities(): LearningPersonality[] {
  const stored = localStorage.getItem('oxide_deck_learning_personalities');
  if (!stored) return DEFAULT_PERSONALITIES;

  try {
    const parsed = JSON.parse(stored);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed.filter((item: any) => item && typeof item.name === 'string' && typeof item.description === 'string')
        .map((item: any) => ({
          id: item.id || crypto.randomUUID(),
          name: item.name,
          description: item.description
        }));
    }
  } catch (error) {
    console.error('Failed to parse learning personalities:', error);
  }

  return DEFAULT_PERSONALITIES;
}

export function saveLearningPersonalities(personalities: LearningPersonality[]): void {
  const cleanPersonalities = personalities
    .filter((persona) => persona?.name?.trim())
    .map((persona) => ({
      id: persona.id || crypto.randomUUID(),
      name: persona.name.trim(),
      description: persona.description?.trim() || 'A helpful learning companion.'
    }));

  localStorage.setItem('oxide_deck_learning_personalities', JSON.stringify(cleanPersonalities));
}

interface CallLLMOptions {
  /** Enforces structured JSON output at the provider API level where supported */
  jsonMode?: 'object' | 'array';
  /** Optional Gemini OpenAPI-subset responseSchema for guaranteed schema-valid JSON */
  geminiSchema?: Record<string, any>;
  maxOutputTokens?: number;
}

async function callLLM(
  task: LLMTask,
  prompt: string,
  systemPrompt: string,
  imageBase64?: string,
  imageMimeType?: string,
  signal?: AbortSignal,
  additionalImages?: { base64: string; mimeType: string }[],
  options?: CallLLMOptions
): Promise<string> {
  const config = getAIConfig();
  const taskConfig = getTaskAIConfig(task);

  const provider = taskConfig.provider === 'global' ? config.provider : taskConfig.provider;
  if (provider === 'gemini' || provider === 'groq') {
    const allowed = await ensureCloudAIConsent(provider);
    if (!allowed) {
      throw new Error(
        "Cloud AI request cancelled. You can enable Cloud AI data sharing or switch to a Local LLM in Settings."
      );
    }
  }
  let model = '';
  if (taskConfig.provider !== 'global' && taskConfig.model.trim()) {
    model = taskConfig.model.trim();
  } else {
    if (provider === 'gemini') {
      model = config.geminiModel || 'gemini-1.5-flash';
    } else if (provider === 'groq') {
      model = config.groqModel || 'llama-3.3-70b-versatile';
    } else if (provider === 'local') {
      model = config.localModel || 'lmstudio-model';
    }
  }

  const promptAddition = taskConfig.promptAddition?.trim();
  const effectiveSystemPrompt = promptAddition
    ? `${systemPrompt}\n\nAdditional Instructions & Guidelines:\n${promptAddition}`
    : systemPrompt;

  const allImages: { base64: string; mimeType: string }[] = [];
  if (imageBase64 && imageMimeType) {
    allImages.push({ base64: imageBase64, mimeType: imageMimeType });
  }
  if (additionalImages && additionalImages.length > 0) {
    for (const img of additionalImages) {
      if (img.base64 && img.mimeType) {
        allImages.push(img);
      }
    }
  }

  if (provider === 'gemini') {
    if (!config.geminiKey) {
      throw new Error("Gemini API key is not configured in Settings.");
    }
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${config.geminiKey}`;

    const parts: any[] = [{ text: `${effectiveSystemPrompt}\n\nUser request:\n${prompt}` }];

    for (const img of allImages) {
      parts.push({
        inlineData: {
          mimeType: img.mimeType,
          data: img.base64
        }
      });
    }

    const sendGeminiRequest = async (genConfig?: Record<string, any>) =>
      fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          contents: [{ parts }],
          ...(genConfig ? { generationConfig: genConfig } : {}),
        }),
        signal,
      });

    let baseGenConfig: Record<string, any> | undefined = options?.jsonMode
      ? {
          temperature: 0.2,
          maxOutputTokens: options.maxOutputTokens || 4096,
          responseMimeType: 'application/json',
          ...(options.geminiSchema ? { responseSchema: options.geminiSchema } : {}),
        }
      : options?.maxOutputTokens
        ? { maxOutputTokens: options.maxOutputTokens }
        : undefined;

    let response = await sendGeminiRequest(baseGenConfig);

    // Graceful fallback if a model variant rejects responseSchema or responseMimeType with HTTP 400
    if (!response.ok && response.status === 400 && options?.jsonMode) {
      if (options.geminiSchema) {
        response = await sendGeminiRequest({
          temperature: 0.2,
          maxOutputTokens: options.maxOutputTokens || 4096,
          responseMimeType: 'application/json',
        });
      }
      if (!response.ok && response.status === 400) {
        response = await sendGeminiRequest(undefined);
      }
    }

    if (!response.ok) {
      const errText = await response.text();
      if (response.status === 503) {
        throw new Error(`503 Service Unavailable: AI provider is overloaded or temporarily unavailable.`);
      }
      throw new Error(`Gemini API Error: ${response.status} - ${errText}`);
    }

    const data = await response.json();
    // Gemini 2.5 / 3 thinking models include { thought: true, text: "..." } before the final output part!
    const candidateParts: any[] = data.candidates?.[0]?.content?.parts || [];
    const nonThoughtTexts = candidateParts
      .filter((p: any) => !p?.thought && typeof p?.text === 'string' && p.text.trim().length > 0)
      .map((p: any) => p.text);
    const text =
      nonThoughtTexts.length > 0
        ? nonThoughtTexts.join('\n')
        : candidateParts
            .filter((p: any) => typeof p?.text === 'string')
            .map((p: any) => p.text)
            .join('\n');

    if (!text) {
      throw new Error("No response text received from Gemini.");
    }
    return text;

  } else if (provider === 'groq') {
    if (!config.groqKey) {
      throw new Error("Groq API key is not configured in Settings.");
    }
    const baseUrl = 'https://api.groq.com/openai/v1';

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${config.groqKey}`,
    };

    let userContent: any = prompt;
    if (allImages.length > 0) {
      userContent = [
        { type: 'text', text: prompt },
        ...allImages.map((img) => ({
          type: 'image_url',
          image_url: { url: `data:${img.mimeType};base64,${img.base64}` }
        }))
      ];
    }

    const messages = [
      { role: 'system', content: effectiveSystemPrompt },
      { role: 'user', content: userContent }
    ];

    const sendGroqRequest = async (useJsonFormat: boolean) =>
      fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          messages,
          temperature: 0.2,
          ...(options?.maxOutputTokens ? { max_tokens: options.maxOutputTokens } : {}),
          ...(useJsonFormat ? { response_format: { type: 'json_object' } } : {}),
        }),
        signal,
      });

    let response = await sendGroqRequest(options?.jsonMode === 'object');
    if (!response.ok && response.status === 400 && options?.jsonMode === 'object') {
      response = await sendGroqRequest(false);
    }

    if (!response.ok) {
      const errText = await response.text();
      if (response.status === 503) {
        throw new Error(`503 Service Unavailable: AI provider is overloaded or temporarily unavailable.`);
      }
      throw new Error(`Groq API Error: ${response.status} - ${errText}`);
    }

    const data = await response.json();
    const text = data.choices?.[0]?.message?.content;
    if (!text) {
      throw new Error("No response content received from Groq.");
    }
    return text;

  } else if (provider === 'local') {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    // Local LLM (LM Studio / Ollama): route through Rust proxy to avoid
    // Tauri WebView CORS restrictions which strip the JSON body on localhost requests.
    const { invoke } = await import('@tauri-apps/api/core');

    const baseUrl = (config.localUrl || 'http://localhost:1234/v1').replace(/\/$/, '');

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer not-needed',
    };

    let userContent: any = prompt;
    if (allImages.length > 0) {
      userContent = [
        { type: 'text', text: prompt },
        ...allImages.map((img) => ({
          type: 'image_url',
          image_url: { url: `data:${img.mimeType};base64,${img.base64}` }
        }))
      ];
    }

    const messages = [
      { role: 'system', content: effectiveSystemPrompt },
      { role: 'user', content: userContent }
    ];

    const requestBody = JSON.stringify({
      model,
      messages,
      temperature: 0.2,
      max_tokens: options?.maxOutputTokens || 4096,
    });

    let responseText: string;
    try {
      responseText = await invoke<string>('proxy_post_request', {
        url: `${baseUrl}/chat/completions`,
        headers,
        body: requestBody,
      });
    } catch (e: any) {
      throw new Error(`Local LLM request failed: ${e}`);
    }

    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    let data: any;
    try {
      data = JSON.parse(responseText);
    } catch {
      throw new Error(`Local LLM returned non-JSON response: ${responseText.substring(0, 200)}`);
    }

    const text = data.choices?.[0]?.message?.content;
    if (!text) {
      throw new Error("No response content received from Local LLM. Check the model is loaded in LM Studio.");
    }
    return text;
  }

  throw new Error("Unknown AI provider.");
}

function stripReasoningAndFences(raw: string): string {
  let s = (raw || "").trim();
  // Remove <think>...</think> or <thinking>...</thinking> blocks from reasoning models
  s = s.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, "").trim();
  // If an unclosed <think> precedes a fenced code block or JSON brace, drop up to the closing/json start
  if (/^<think(?:ing)?>/i.test(s)) {
    const fenceIdx = s.indexOf("```");
    if (fenceIdx !== -1) {
      s = s.slice(fenceIdx);
    }
  }

  // Extract fenced ```json ... ``` block anywhere in the response if present
  const fencedMatch = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fencedMatch && fencedMatch[1]?.trim()) {
    return fencedMatch[1].trim();
  }

  if (s.startsWith("```")) {
    s = s.replace(/^```[a-zA-Z]*\s*/, "");
    s = s.replace(/\s*```$/, "");
  }
  return s.trim();
}

function cleanJson(text: string): string {
  return stripReasoningAndFences(text);
}

/**
 * Walks a candidate JSON string character-by-character to:
 *  - escape literal unescaped newlines/tabs/CRs inside double-quoted string literals,
 *  - strip // and /* *\/ comments outside string literals,
 *  - remove trailing commas before } or ],
 *  - auto-close truncated strings/arrays/objects if output hit maxOutputTokens.
 */
function repairJsonCandidate(input: string, closeTruncated = false): string {
  const src = input
    .trim()
    .replace(/^[\u200B-\u200D\uFEFF]+/, "");

  let out = "";
  let inString = false;
  let escaped = false;
  const stack: ("}" | "]")[] = [];

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1];

    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = false;
        out += ch;
        continue;
      }
      if (ch === "\n") {
        out += "\\n";
        continue;
      }
      if (ch === "\r") {
        continue;
      }
      if (ch === "\t") {
        out += "\\t";
        continue;
      }
      out += ch;
    } else {
      // Strip // single-line comments outside strings
      if (ch === "/" && next === "/") {
        while (i < src.length && src[i] !== "\n") i++;
        continue;
      }
      // Strip /* ... */ block comments outside strings
      if (ch === "/" && next === "*") {
        i += 2;
        while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i++;
        i++;
        continue;
      }
      if (ch === '"') {
        inString = true;
        out += ch;
        continue;
      }
      if (ch === "{") {
        stack.push("}");
        out += ch;
        continue;
      }
      if (ch === "[") {
        stack.push("]");
        out += ch;
        continue;
      }
      if ((ch === "}" || ch === "]") && stack.length > 0) {
        stack.pop();
        out += ch;
        continue;
      }
      out += ch;
    }
  }

  if (closeTruncated) {
    if (inString) {
      out += '"';
    }
    // Remove dangling trailing comma or incomplete ": " at truncation boundary
    out = out.replace(/,\s*$/, "");
    while (stack.length > 0) {
      out += stack.pop();
    }
  }

  // Remove trailing commas before closing } or ]
  out = out.replace(/,(\s*[}\]])/g, "$1");
  return out;
}

/**
 * Extracts all balanced {...} or [...] blocks from arbitrary LLM text (ignoring braces inside quotes),
 * plus any trailing truncated block starting with openChar.
 */
function extractBalancedCandidates(
  rawText: string,
  openChar: "{" | "[",
  closeChar: "}" | "]"
): string[] {
  const candidates: string[] = [];
  const cleaned = stripReasoningAndFences(rawText);
  if (cleaned) candidates.push(cleaned);

  const scanText = (rawText || "").replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, "");
  let depth = 0;
  let startIdx = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < scanText.length; i++) {
    const ch = scanText[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === openChar) {
      if (depth === 0) startIdx = i;
      depth++;
    } else if (ch === closeChar && depth > 0) {
      depth--;
      if (depth === 0 && startIdx !== -1) {
        candidates.push(scanText.slice(startIdx, i + 1));
        startIdx = -1;
      }
    }
  }

  // If truncated before final closing brace/bracket, add the unclosed tail so repairJsonCandidate(..., true) can close it
  if (depth > 0 && startIdx !== -1) {
    candidates.push(scanText.slice(startIdx));
  }

  // Sort balanced candidates after `cleaned` so larger / later complete blocks win over tiny preamble braces
  if (candidates.length > 2) {
    const [first, ...rest] = candidates;
    rest.sort((a, b) => b.length - a.length);
    return [first, ...rest];
  }

  return candidates;
}

function tryParseJsonCandidates(candidates: string[]): any {
  for (const cand of candidates) {
    if (!cand || !cand.trim()) continue;
    try {
      return JSON.parse(cand);
    } catch {
      // Try repaired syntax (trailing commas, unescaped newlines, comments)
      try {
        return JSON.parse(repairJsonCandidate(cand, false));
      } catch {
        // Try closing truncated braces/strings
        try {
          return JSON.parse(repairJsonCandidate(cand, true));
        } catch {
          // continue to next candidate
        }
      }
    }
  }
  return undefined;
}

function parseJsonArrayResponse<T>(responseText: string, invalidFormatMessage: string): T[] {
  const candidates = extractBalancedCandidates(responseText, "[", "]");
  const parsed = tryParseJsonCandidates(candidates);
  if (Array.isArray(parsed)) {
    return parsed as T[];
  }
  console.error("Failed to parse AI array response:", responseText);
  throw new Error(invalidFormatMessage);
}

/**
 * AI Scans raw text to extract key terms and definitions
 */
export async function scanTextForFlashcards(text: string): Promise<GeneratedFlashcard[]> {
  const systemPrompt = `You are an expert educational AI. Analyze the text provided and extract the key terms, concepts, or formulas along with their definitions or explanations.
Output ONLY a JSON array of objects. Do not include any conversational text or markdown code blocks (e.g. do not wrap in \`\`\`json).
Each object in the array must have the following structure:
{
  "front": "The term, question, or concept",
  "back": "The definition, explanation, or answer",
  "tags": "A single comma-separated string of relevant categories or tag labels, or empty"
}
Keep definitions concise but comprehensive.`;

  const prompt = `Please extract terms and definitions from the following text:\n\n${text}`;
  const responseText = await callLLM('scan', prompt, systemPrompt);

  return parseJsonArrayResponse<GeneratedFlashcard>(
    responseText,
    "AI response was not in the expected JSON format. Please try again.",
  );
}

/**
 * AI scans PDF-derived text and returns flashcards plus exact source terms to highlight.
 */
/**
 * AI scans PDF-derived text and returns flashcards plus exact source terms to highlight.
 */
export async function scanPdfTextForFlashcards(
  text: string,
  sourceMode: 'document' | 'selection' = 'document',
  customInstructions?: string,
): Promise<PdfGeneratedFlashcard[]> {
  const scopeInstruction =
    sourceMode === 'selection'
      ? "The text comes from a user-selected PDF excerpt. Only extract definitions found inside that excerpt."
      : "The text comes from a full PDF document. Extract the most useful definitions from the document.";

  const customInstructionSnippet = customInstructions?.trim()
    ? `\n\nUSER CUSTOM INSTRUCTIONS:\n${customInstructions.trim()}\nStrictly follow these custom user instructions when deciding which terms to extract and how to explain or format them.`
    : "";

  const systemPrompt = `You are an expert educational AI. Analyze the PDF text provided and extract key terms, concepts, or formulas with their definitions or explanations.
Output ONLY a JSON array of objects. Do not include any conversational text or markdown code blocks.
Each object in the array must have the following structure:
{
  "front": "The term, question, or concept",
  "back": "The definition, explanation, or answer",
  "tags": "A single comma-separated string of relevant categories or tag labels, or empty",
  "sourceTerm": "The exact term text copied verbatim from the source PDF text for highlighting",
  "sourceContext": "A short supporting snippet copied from the source text, or empty",
  "sourceMode": "${sourceMode}"
}
Rules:
- "sourceTerm" must be copied exactly from the provided source text and should match the visible term text to highlight.
- Return only terms that actually appear in the source text.
- Keep definitions concise but comprehensive.
- ${scopeInstruction}${customInstructionSnippet}`;

  const prompt = `Please extract terms and definitions from the following PDF text:${customInstructions?.trim() ? `\n(Guidance: ${customInstructions.trim()})` : ""}\n\n${text}`;
  const responseText = await callLLM('scan', prompt, systemPrompt);
  const parsed = parseJsonArrayResponse<PdfGeneratedFlashcard>(
    responseText,
    "AI response for the PDF scan was not in the expected JSON format. Please try again.",
  );

  return parsed.map((item) => ({
    ...item,
    sourceTerm: item.sourceTerm?.trim() || item.front,
    sourceContext: item.sourceContext?.trim() || "",
    sourceMode,
  }));
}

/**
 * Step 1: AI identifies which terms in the PDF text have definitions worth extracting.
 * Returns a plain string array of term names.
 */
async function identifyDefinableTerms(text: string, customInstructions?: string): Promise<string[]> {
  const customInstructionSnippet = customInstructions?.trim()
    ? `\n- Follow user instructions: ${customInstructions.trim()}`
    : "";

  const systemPrompt = `You are an expert educational AI. Your ONLY task is to read the provided text and identify every term, concept, or formula that has a clear definition or explanation in the text.
Output ONLY a JSON array of strings. Do not include any conversational text or markdown code blocks.
Example output: ["Photosynthesis", "Mitosis", "Ohm's Law"]
Rules:
- Only include terms that are actually defined or explained in the text.
- Do not include general topics or section headings unless they are defined.
- Keep the term names concise — use the exact phrasing from the text.${customInstructionSnippet}`;

  const prompt = `Identify all terms that have definitions in the following text:${customInstructions?.trim() ? `\n(User Guidance: ${customInstructions.trim()})` : ""}\n\n${text}`;
  const responseText = await callLLM('scan', prompt, systemPrompt);
  return parseJsonArrayResponse<string>(
    responseText,
    "AI response for term identification was not in the expected JSON format. Please try again.",
  );
}

/**
 * Step 2: Given a list of identified terms, ask AI to extract definitions for each from the source text.
 */
async function extractDefinitionsForTerms(
  text: string,
  terms: string[],
  customInstructions?: string,
): Promise<PdfGeneratedFlashcard[]> {
  const termsListStr = terms.map((t, i) => `${i + 1}. ${t}`).join("\n");

  const customInstructionSnippet = customInstructions?.trim()
    ? `\n- USER CUSTOM INSTRUCTIONS: ${customInstructions.trim()}\nFollow these instructions for formatting, style, or emphasis in the definitions.`
    : "";

  const systemPrompt = `You are an expert educational AI. You are given a PDF document and a numbered list of terms that have been identified as having definitions in the document.
For each term, find its definition or explanation in the text and create a flashcard.
Output ONLY a JSON array of objects. Do not include any conversational text or markdown code blocks.
Each object in the array must have the following structure:
{
  "front": "The term, question, or concept",
  "back": "The definition, explanation, or answer",
  "tags": "A single comma-separated string of relevant categories or tag labels, or empty",
  "sourceTerm": "The exact term text copied verbatim from the source PDF text for highlighting",
  "sourceContext": "A short supporting snippet copied from the source text, or empty",
  "sourceMode": "document"
}
Rules:
- Create one flashcard per term from the list.
- "sourceTerm" must be copied exactly from the provided source text.
- Keep definitions concise but comprehensive.
- If you cannot find a definition for a term, skip it.${customInstructionSnippet}`;

  const prompt = `Here are the terms to extract definitions for:\n${termsListStr}\n\nSource PDF text:${customInstructions?.trim() ? `\n(Guidance: ${customInstructions.trim()})` : ""}\n\n${text}`;
  const responseText = await callLLM('scan', prompt, systemPrompt);
  const parsed = parseJsonArrayResponse<PdfGeneratedFlashcard>(
    responseText,
    "AI response for definition extraction was not in the expected JSON format. Please try again.",
  );

  return parsed.map((item) => ({
    ...item,
    sourceTerm: item.sourceTerm?.trim() || item.front,
    sourceContext: item.sourceContext?.trim() || "",
    sourceMode: "document" as const,
  }));
}

/**
 * AI scans PDF pages with vision to locate a specific diagram requested by user prompt,
 * extracts flashcard text, and returns the diagram image URL attached to the card.
 */
/**
 * AI scans PDF pages to locate a definition, concept, or diagram requested by user prompt,
 * extracts flashcard name and comprehensive definition/explanation, and attaches any relevant diagram/graphic image.
 */
export async function definitionSearchInPdfWithAI(
  pdfArrayBuffer: ArrayBuffer | ArrayBufferLike | Uint8Array,
  searchPrompt: string,
  pdfExtraction: { pageCount: number; pages: { pageNumber: number; text: string }[] }
): Promise<PdfGeneratedFlashcard & { front_image_url?: string; back_image_url?: string }> {
  const { renderPdfPageToImage } = await import("./pdf");

  // Step 1: Find best matching target page matching prompt keywords or explicit page
  let targetPageNumber = 1;
  const promptLower = searchPrompt.toLowerCase();
  
  // Check if user specifically requested a page (e.g. "page 4" or "p. 12")
  const pageMatch = searchPrompt.match(/(?:page|p\.?)\s*(\d+)/i);
  const explicitPage = pageMatch ? parseInt(pageMatch[1], 10) : null;
  if (explicitPage && explicitPage >= 1 && explicitPage <= pdfExtraction.pageCount) {
    targetPageNumber = explicitPage;
  } else {
    const stopWords = new Set(["what", "is", "the", "find", "definition", "of", "and", "in", "a", "an", "for", "diagram", "explain", "describe", "show", "me", "to", "how", "does"]);
    const queryWords = promptLower.match(/\b[a-z0-9_-]{2,}\b/g) || [];
    const importantKeywords = queryWords.filter((w) => !stopWords.has(w));

    let bestPage = 1;
    let bestScore = -1;
    for (const p of pdfExtraction.pages) {
      const lower = p.text.toLowerCase();
      let score = 0;
      for (const kw of importantKeywords) {
        if (lower.includes(kw)) {
          const occurrences = lower.split(kw).length - 1;
          score += occurrences * (kw.length > 4 ? 3 : 1);
        }
      }
      if (score > bestScore) {
        bestScore = score;
        bestPage = p.pageNumber;
      }
    }
    if (bestScore > 0) {
      targetPageNumber = bestPage;
    }
  }

  // Render high-res PDF page as WebP image
  const pageImageWebP = await renderPdfPageToImage(pdfArrayBuffer, targetPageNumber, 2.0);
  const base64Data = pageImageWebP.replace(/^data:image\/[a-z]+;base64,/, "");

  const systemPrompt = `You are an expert educational AI assistant that extracts precise definitions, concepts, formulas, or diagrams from a PDF page based on a user's prompt.
User search prompt: "${searchPrompt}".

Analyze the attached PDF page image and the page text context:
1. Identify the specific term, concept, formula, or question matching the user's prompt for the "front" of the flashcard.
2. Provide a clear, accurate, and comprehensive definition, explanation, or answer for the "back" of the flashcard.
3. If the user asked for a diagram/picture/graphic OR if there is an illustrative diagram, graph, chart, anatomy figure, or visual schema on this page that clearly illustrates the concept:
   - Provide "box_2d": [ymin, xmin, ymax, xmax] with normalized 0..1000 integer bounding box coordinates around ONLY the graphic/diagram.
   - If no relevant diagram/graphic exists or the concept is purely textual, set "box_2d": null.

Output ONLY a single valid JSON object. Do not include markdown code blocks or text outside JSON.
Format:
{
  "front": "Term / Question / Concept Name",
  "back": "Detailed definition, explanation, formula, or breakdown",
  "tags": "definition, pdf",
  "sourceTerm": "The exact term from the source text to highlight",
  "sourcePage": ${targetPageNumber},
  "box_2d": [ymin, xmin, ymax, xmax]
}`;

  const pageText = pdfExtraction.pages.find((p) => p.pageNumber === targetPageNumber)?.text || "";
  const userPrompt = `User Search Prompt: "${searchPrompt}"\nTarget Page: ${targetPageNumber}\nPage text context:\n${pageText}`;

  const responseText = await callLLM("scan", userPrompt, systemPrompt, base64Data, "image/webp");
  
  const cleanJson = responseText.replace(/```json\s*/gi, "").replace(/```\s*/g, "").trim();
  let parsed: any = {};
  try {
    parsed = JSON.parse(cleanJson);
  } catch {
    const jsonMatch = cleanJson.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      parsed = JSON.parse(jsonMatch[0]);
    } else {
      throw new Error("AI response was not valid JSON format.");
    }
  }

  // Crop the actual picture/diagram image using AI bounding box if returned
  let croppedDiagramWebP: string | null = null;
  let detectedDiagramData: string | null = null;
  if (Array.isArray(parsed.box_2d) && parsed.box_2d.length === 4) {
    try {
      croppedDiagramWebP = await cropWebPImageWithPadding(pageImageWebP, parsed.box_2d as [number, number, number, number], 16, 0.90);
      try {
        const labelInfo = await detectDiagramLabelsWithAI(croppedDiagramWebP, "image/webp", undefined, {
          title: parsed.front?.trim() || searchPrompt,
          pageText,
        });
        if (labelInfo.labels.length > 0) {
          detectedDiagramData = serializeDiagramData({ labels: labelInfo.labels });
        }
      } catch (lblErr) {
        console.warn("Optional label detection on searched PDF diagram skipped:", lblErr);
      }
    } catch (e) {
      console.warn("Failed to crop diagram with box_2d:", e);
    }
  }

  const frontText = parsed.front?.trim() || searchPrompt;
  const backText = parsed.back?.trim() || (croppedDiagramWebP ? "Visual diagram illustration" : "");

  return {
    front: frontText,
    back: backText,
    tags: parsed.tags || (croppedDiagramWebP ? "diagram, pdf" : "definition, pdf"),
    sourceTerm: parsed.sourceTerm?.trim() || frontText,
    sourcePage: targetPageNumber,
    sourceMode: "document",
    ...(croppedDiagramWebP ? { back_image_url: croppedDiagramWebP } : {}),
    ...(detectedDiagramData ? { diagram_data: detectedDiagramData } : {}),
  };
}

/**
 * Backward compatibility alias for definitionSearchInPdfWithAI
 */
export const extractDiagramFromPdfWithAI = definitionSearchInPdfWithAI;

/**
 * Two-step smart scan: identifies definable terms first, then extracts definitions.
 * Provides a progress callback so the UI can show status updates between steps.
 */
export async function smartScanPdfForFlashcards(
  text: string,
  onProgress?: (step: number, message: string) => void,
  customInstructions?: string,
): Promise<PdfGeneratedFlashcard[]> {
  // Step 1: Identify terms
  onProgress?.(1, "AI is identifying definable terms in the PDF...");
  const terms = await identifyDefinableTerms(text, customInstructions);

  if (terms.length === 0) {
    return [];
  }

  // Step 2: Extract definitions for identified terms
  onProgress?.(2, `Found ${terms.length} terms. AI is now extracting definitions...`);
  const cards = await extractDefinitionsForTerms(text, terms, customInstructions);

  return cards;
}

/**
 * AI Scans an image (e.g. from camera) to extract key terms and definitions
 */
export async function scanImageForFlashcards(base64Image: string, mimeType: string): Promise<GeneratedFlashcard[]> {
  const systemPrompt = `You are an expert educational AI. Analyze the image provided, which is a photo of a textbook page, slide, or handwritten notes. Extract the key terms, concepts, or formulas along with their definitions or explanations.
Output ONLY a JSON array of objects. Do not include any conversational text or markdown code blocks.
Each object in the array must have the following structure:
{
  "front": "The term, question, or concept",
  "back": "The definition, explanation, or answer",
  "tags": "A single comma-separated string of relevant categories or tag labels, or empty"
}
Keep definitions concise but comprehensive.`;

  const prompt = "Please scan this image of a page/document and extract key terms and definitions.";
  const responseText = await callLLM('scan', prompt, systemPrompt, base64Image, mimeType);

  try {
    const cleaned = cleanJson(responseText);
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed)) {
      return parsed as GeneratedFlashcard[];
    }
    throw new Error("Response was not a JSON array.");
  } catch (e) {
    console.error("Failed to parse AI response from image:", responseText, e);
    throw new Error("AI response was not in the expected JSON format. Please try again.");
  }
}

/**
 * AI Validates a user's typed answer against the correct flashcard back (definition)
 */
export async function validateFlashcardAnswer(front: string, back: string, userAnswer: string): Promise<ValidationResult> {
  const systemPrompt = `You are an AI learning assistant that grades student answers.
Compare the student's answer to the correct definition (the key reference).
Determine if the student understands the core concept. They do not need to match word-for-word, but they must capture the correct meaning and essential elements.
Output ONLY a JSON object. Do not include conversational text or markdown code blocks.
The object must have the following structure:
{
  "score": <number from 0 to 100 reflecting how correct/complete the user's answer is>,
  "feedback": "A very brief explanation (1-2 sentences) of what they got right, what they missed, or how close they were."
}`;

  const prompt = `Flashcard Front (Concept/Question): "${front}"
Correct Reference Definition: "${back}"
Student's Typed Answer: "${userAnswer}"`;

  const responseText = await callLLM('validate', prompt, systemPrompt);

  try {
    const cleaned = cleanJson(responseText);
    const parsed = JSON.parse(cleaned);
    if (typeof parsed.score === 'number' && typeof parsed.feedback === 'string') {
      return parsed as ValidationResult;
    }
    throw new Error("Response fields invalid.");
  } catch (e) {
    console.error("Failed to validate flashcard answer:", responseText, e);
    // Fallback validation
    return {
      score: userAnswer.trim().toLowerCase() === back.trim().toLowerCase() ? 100 : 50,
      feedback: "Failed to query AI validator. Evaluated simple match."
    };
  }
}

export async function validateTeachingExplanation(front: string, back: string, userAnswer: string, persona: LearningPersonality): Promise<ValidationResult> {
  const systemPrompt = `You are ${persona.name}, ${persona.description}. A learner is explaining a flashcard concept to you.
Judge how clearly and accurately they explained it from your perspective.
Use the correct definition as the reference and be encouraging but honest.
Output ONLY a JSON object. Do not include conversational text or markdown code blocks.
The object must have the following structure:
{
  "score": <number from 0 to 100 reflecting how correct/complete the user's explanation is>,
  "feedback": "A brief explanation (1-2 sentences) of what the learner explained well and what they should add or clarify."
}`;

  const prompt = `Flashcard Front (Concept/Question): "${front}"
Correct Reference Definition: "${back}"
Learner's Explanation to You: "${userAnswer}"`;

  const responseText = await callLLM('teach', prompt, systemPrompt);

  try {
    const cleaned = cleanJson(responseText);
    const parsed = JSON.parse(cleaned);
    if (typeof parsed.score === 'number' && typeof parsed.feedback === 'string') {
      return parsed as ValidationResult;
    }
    throw new Error("Response fields invalid.");
  } catch (e) {
    console.error("Failed to validate teaching explanation:", responseText, e);
    return {
      score: userAnswer.trim().toLowerCase().includes(back.trim().toLowerCase().split(' ')[0]) ? 70 : 45,
      feedback: "The explanation was received, but the AI validator could not parse the response. Try giving a clearer explanation."
    };
  }
}

export async function runTeachingDialogue(
  front: string,
  back: string,
  userAnswer: string,
  persona: LearningPersonality,
  conversationHistory: Array<{ role: 'assistant' | 'user'; content: string }>
): Promise<TeachingTurnResult> {
  const systemPrompt = `You are ${persona.name}, ${persona.description}. You are having a lively, challenging conversation with a learner trying to explain a flashcard concept.
Stay in character and sound like a real person who asks probing questions, not a robot. Your job is to push the learner to think more deeply while staying encouraging.
Use the correct definition as the reference. After the learner's latest response, give a brief assessment, then ask one tricky follow-up question that makes them think harder.
Output ONLY a JSON object. Do not include conversational text or markdown code blocks.
The object must have the following structure:
{
  "score": <number from 0 to 100>,
  "feedback": "A short, conversational response to the learner's most recent answer",
  "nextPrompt": "One challenging follow-up question for the learner",
  "shouldContinue": true
}`;

  const historyText = conversationHistory.map(item => `${item.role === 'user' ? 'Learner' : persona.name}: ${item.content}`).join('\n');
  const prompt = `Flashcard Front (Concept/Question): "${front}"
Correct Reference Definition: "${back}"
Conversation so far:
${historyText}

Latest learner answer: "${userAnswer}"`;

  const responseText = await callLLM('teach', prompt, systemPrompt);

  try {
    const cleaned = cleanJson(responseText);
    const parsed = JSON.parse(cleaned);
    if (
      typeof parsed.score === 'number' &&
      typeof parsed.feedback === 'string' &&
      typeof parsed.nextPrompt === 'string' &&
      typeof parsed.shouldContinue === 'boolean'
    ) {
      return parsed as TeachingTurnResult;
    }
    throw new Error("Response fields invalid.");
  } catch (e) {
    console.error("Failed to run teaching dialogue:", responseText, e);
    return {
      score: userAnswer.trim().toLowerCase().includes(back.trim().toLowerCase().split(' ')[0]) ? 72 : 44,
      feedback: "That was a thoughtful start. I still want you to be more precise and connect your explanation back to the key idea.",
      nextPrompt: "Can you explain why that definition matters in a concrete example?",
      shouldContinue: true
    };
  }
}

/**
 * AI Generates a Quiz (distractor multiple-choice and short answer) from existing flashcards
 */
export async function generateQuizFromFlashcards(
  flashcards: { front: string; back: string }[],
  questionCount: number = 5
): Promise<QuizQuestion[]> {
  const systemPrompt = `You are an expert AI quiz generator.
Based on the provided list of flashcards (terms and definitions), generate a quiz with ${questionCount} questions.
Create a mix of Multiple Choice (type: 'multiple-choice') and Short Answer (type: 'short-answer') questions.
For multiple-choice questions, provide 4 options, and set 'correctAnswer' to the index (0, 1, 2, or 3) of the correct option. Ensure that the other 3 options (distractors) are plausible and educational, drawing from other flashcards if relevant.
For short-answer questions, the 'correctAnswer' should be the correct reference definition/answer text (which we will validate later using AI).
Output ONLY a JSON array of objects. Do not include conversational text or markdown code blocks.
Each object in the array must look like this:
{
  "id": "unique_question_id_string",
  "type": "multiple-choice" or "short-answer",
  "question": "The question prompt. E.g. 'What is the definition of CPU?' or 'Explain the concept of X.'",
  "options": ["option 0", "option 1", "option 2", "option 3"], // Only include for 'multiple-choice'
  "correctAnswer": "index_as_string_0_to_3" or "full_text_reference_answer"
}`;

  const cardsText = JSON.stringify(flashcards.map(c => ({ term: c.front, definition: c.back })));
  const prompt = `Generate a quiz from these flashcards:\n\n${cardsText}`;

  const responseText = await callLLM('quiz', prompt, systemPrompt);

  try {
    const cleaned = cleanJson(responseText);
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed)) {
      return parsed as QuizQuestion[];
    }
    throw new Error("Response is not an array.");
  } catch (e) {
    console.error("Failed to generate quiz:", responseText, e);
    throw new Error("AI failed to generate a quiz in the correct format. Please try again.");
  }
}

// ===== TEST SCANNING (real-life subject exams) =====

export type ExtractedTestQuestionType = 'multiple-choice' | 'short-answer' | 'long-answer' | 'true-false' | 'maths';

export interface ExtractedTestQuestion {
  type: ExtractedTestQuestionType;
  question: string;
  options?: string[];
  correctAnswer?: string;
  /** The student's answer as written on the scanned paper, if visible. */
  userAnswer?: string;
  /** The points or score earned for this specific question (e.g. 100 for correct, 0 for wrong, or partial score). */
  score?: number | null;
  /** Step-by-step mathematical working out or derivation, if applicable. */
  mathWork?: string;
}

export interface AnalyzedTestMetadata {
  name: string;
  description: string;
  score: number | null;
  maxScore: number | null;
  testDate: string | null;
}

/**
 * AI scans raw text (e.g. pasted exam content) and extracts structured test questions.
 */
export async function scanTextForTestQuestions(text: string, signal?: AbortSignal): Promise<ExtractedTestQuestion[]> {
  const systemPrompt = `You are an expert educational AI. Analyze the provided text, which contains a completed or blank exam or test paper (including any student written answers), and extract each question as a structured object.
Output ONLY a JSON array of objects. Do not include any conversational text or markdown code blocks.
Each object in the array must have the following structure:
{
  "type": "multiple-choice" | "short-answer" | "long-answer" | "true-false" | "maths",
  "question": "The full question text, copied verbatim where possible",
  "options": ["option A", "option B", ...], // ONLY for multiple-choice; omit or empty otherwise
  "correctAnswer": "The correct answer to the question (transcribe from paper if shown, OR calculate/provide the correct answer yourself)",
  "userAnswer": "The student's answer as written/selected on the paper, if visible; otherwise omit or empty",
  "score": <number for score earned on this question, e.g. 100 if userAnswer is correct, 0 if wrong; or points written on paper; or null if no student answer is present>,
  "mathWork": "Step-by-step mathematical calculations, equations, or derivations shown on the paper or solved by AI"
}
Rules:
- Preserve the original question wording as closely as possible.
- For multiple-choice, list all the options exactly as written.
- Provide "correctAnswer" for every question. If the correct answer is written on the paper, transcribe it; otherwise solve/provide the accurate answer.
- Include "userAnswer" if the student's handwritten, selected, or typed answer is visible in the source; otherwise omit it.
- Grade or calculate "score" for each question. If student's answer is present, assign a numeric score.
- For mathematical or equation questions (or when step-by-step working out is shown on paper), set type to "maths" and transcribe or provide the step-by-step working out in "mathWork".`;

  const prompt = `Please extract the test questions from the following text:\n\n${text}`;
  const responseText = await callLLM('test', prompt, systemPrompt, undefined, undefined, signal);
  const parsed = parseJsonArrayResponse<any>(
    responseText,
    "AI response was not in the expected JSON format. Please try again.",
  );
  return parsed.map((q: any) => ({
    type: q.type || 'short-answer',
    question: q.question || '',
    options: Array.isArray(q.options) ? q.options : [],
    correctAnswer: q.correctAnswer || '',
    userAnswer: q.userAnswer || '',
    score: typeof q.score === 'number' ? q.score : (typeof q.score === 'string' && q.score.trim() !== '' && !isNaN(Number(q.score)) ? Number(q.score) : null),
    mathWork: q.mathWork || '',
  }));
}

/**
 * AI scans PDF-derived text and extracts structured test questions.
 */
export async function scanPdfForTestQuestions(promptText: string, signal?: AbortSignal): Promise<ExtractedTestQuestion[]> {
  const systemPrompt = `You are an expert educational AI. Analyze the provided PDF text, which contains a completed or blank exam or test paper (including any student written answers), and extract each question as a structured object.
Output ONLY a JSON array of objects. Do not include any conversational text or markdown code blocks.
Each object in the array must have the following structure:
{
  "type": "multiple-choice" | "short-answer" | "long-answer" | "true-false" | "maths",
  "question": "The full question text, copied verbatim where possible",
  "options": ["option A", "option B", ...], // ONLY for multiple-choice; omit or empty otherwise
  "correctAnswer": "The correct answer to the question (transcribe from paper if shown, OR calculate/provide the correct answer yourself)",
  "userAnswer": "The student's answer as written/selected on the paper, if visible; otherwise omit or empty",
  "score": <number for score earned on this question, e.g. 100 if userAnswer is correct, 0 if wrong; or points written on paper; or null if no student answer is present>,
  "mathWork": "Step-by-step mathematical calculations, equations, or derivations shown on the paper or solved by AI"
}
Rules:
- Preserve the original question wording as closely as possible.
- For multiple-choice, list all the options exactly as written.
- Provide "correctAnswer" for every question. If the correct answer is written on the paper, transcribe it; otherwise solve/provide the accurate answer.
- Include "userAnswer" if the student's handwritten, selected, or typed answer is visible in the source; otherwise omit it.
- Grade or calculate "score" for each question. If student's answer is present, assign a numeric score.
- For mathematical or equation questions (or when step-by-step working out is shown on paper), set type to "maths" and transcribe or provide the step-by-step working out in "mathWork".`;

  const prompt = `Please extract the test questions from the following PDF text:\n\n${promptText}`;
  const responseText = await callLLM('test', prompt, systemPrompt, undefined, undefined, signal);
  const parsed = parseJsonArrayResponse<any>(
    responseText,
    "AI response for the PDF scan was not in the expected JSON format. Please try again.",
  );
  return parsed.map((q: any) => ({
    type: q.type || 'short-answer',
    question: q.question || '',
    options: Array.isArray(q.options) ? q.options : [],
    correctAnswer: q.correctAnswer || '',
    userAnswer: q.userAnswer || '',
    score: typeof q.score === 'number' ? q.score : (typeof q.score === 'string' && q.score.trim() !== '' && !isNaN(Number(q.score)) ? Number(q.score) : null),
    mathWork: q.mathWork || '',
  }));
}

/**
 * AI scans an image (photo of an exam paper) and extracts structured test questions.
 */
export async function scanImageForTestQuestions(base64Image: string, mimeType: string, signal?: AbortSignal): Promise<ExtractedTestQuestion[]> {
  const systemPrompt = `You are an expert educational AI. Analyze the provided image, which is a photo or scan of an exam or test paper (including any student handwritten/selected answers). Extract each question as a structured object.
Output ONLY a JSON array of objects. Do not include any conversational text or markdown code blocks.
Each object in the array must have the following structure:
{
  "type": "multiple-choice" | "short-answer" | "long-answer" | "true-false" | "maths",
  "question": "The full question text, transcribed as accurately as possible",
  "options": ["option A", "option B", ...], // ONLY for multiple-choice; omit or empty otherwise
  "correctAnswer": "The correct answer to the question (transcribe from paper if shown, OR calculate/provide the correct answer yourself)",
  "userAnswer": "The student's handwritten/selected answer transcribed from the image, if visible; otherwise omit or empty",
  "score": <number for score earned on this question, e.g. 100 if userAnswer is correct, 0 if wrong; or points written on paper; or null if no student answer is present>,
  "mathWork": "Step-by-step mathematical calculations, equations, or derivations shown on the paper or solved by AI"
}
Rules:
- Transcribe the question text as accurately as possible from the image.
- For multiple-choice, list all the options exactly as written.
- Provide "correctAnswer" for every question. If the correct answer is shown on the paper, transcribe it; otherwise calculate/provide the accurate answer.
- Include "userAnswer" if the student's handwritten or selected answer is visible in the image; transcribe it accurately; otherwise omit it.
- Grade or calculate "score" for each question. If student's answer is present, assign a numeric score.
- For mathematical or equation questions (or when step-by-step working out is shown on paper), set type to "maths" and transcribe or provide the step-by-step working out in "mathWork".`;

  const prompt = "Please scan this image of an exam/test paper and extract all the questions.";
  const responseText = await callLLM('test', prompt, systemPrompt, base64Image, mimeType, signal);

  try {
    const cleaned = cleanJson(responseText);
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed)) {
      return parsed.map((q: any) => ({
        type: q.type || 'short-answer',
        question: q.question || '',
        options: Array.isArray(q.options) ? q.options : [],
        correctAnswer: q.correctAnswer || '',
        userAnswer: q.userAnswer || '',
        score: typeof q.score === 'number' ? q.score : (typeof q.score === 'string' && q.score.trim() !== '' && !isNaN(Number(q.score)) ? Number(q.score) : null),
        mathWork: q.mathWork || '',
      }));
    }
    throw new Error("Response was not a JSON array.");
  } catch (e) {
    console.error("Failed to parse AI response from image:", responseText, e);
    throw new Error("AI response was not in the expected JSON format. Please try again.");
  }
}

// ===== TEST ANSWER REVIEW (AI comments on each question) =====

export interface TestQuestionReview {
  questionIndex: number;
  isCorrect: boolean;
  userAnswer: string;
  correctAnswer: string;
  feedback: string;
}

/**
 * AI reviews the user's answers to a saved test and produces per-question commentary,
 * focusing on questions the user got wrong.
 *
 * @param questions The test questions (with correct answers, if available).
 * @param userAnswers The user's answers, indexed parallel to `questions`. Empty string = skipped.
 * @returns Per-question review array, indexed parallel to `questions`.
 */
export async function reviewTestAnswers(
  questions: { question: string; type: string; options?: string[] | null; correctAnswer?: string | null }[],
  userAnswers: string[],
): Promise<TestQuestionReview[]> {
  const items = questions.map((q, i) => ({
    index: i,
    type: q.type,
    question: q.question,
    options: q.options ?? null,
    correctAnswer: q.correctAnswer ?? null,
    userAnswer: userAnswers[i] ?? "",
  }));

  const systemPrompt = `You are an expert educational AI reviewing a student's completed exam.
For each question, compare the student's answer to the correct answer (if provided). Determine whether the student's answer is correct, and write a concise, helpful comment.
- If the student's answer is correct, briefly affirm it.
- If the student's answer is wrong or incomplete, explain WHY it is wrong, what the correct answer is, and what the student should study to improve.
- If no correct answer was provided for a question, do your best to evaluate the student's answer on its merits and provide the correct answer yourself with a brief explanation.
- If the student left the answer blank, mark it incorrect and explain what the correct answer would be.
Output ONLY a JSON array of objects. Do not include conversational text or markdown code blocks.
Each object must have this structure:
{
  "questionIndex": <the zero-based index of the question>,
  "isCorrect": <true or false>,
  "userAnswer": "The student's answer, echoed back",
  "correctAnswer": "The correct answer",
  "feedback": "A concise (1-3 sentence) comment explaining the result and how to improve"
}
The array must contain one object per question, in the same order as the input.`;

  const prompt = `Please review the student's answers to the following test questions:\n\n${JSON.stringify(items, null, 2)}`;
  const responseText = await callLLM('validate', prompt, systemPrompt);

  try {
    const cleaned = cleanJson(responseText);
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed)) {
      return parsed as TestQuestionReview[];
    }
    throw new Error("Response was not a JSON array.");
  } catch (e) {
    console.error("Failed to review test answers:", responseText, e);
    throw new Error("AI failed to review the test answers. Please try again.");
  }
}

/**
 * AI analyzes scanned test content (text or PDF-extracted text) and infers the
 * test metadata: name, description, score, max score, and test date.
 * Used to auto-fill the metadata form after a scan.
 *
 * @param sourceText The raw text extracted from the scanned test paper.
 * @param questions The questions extracted from the same source (used to infer max score).
 */
export async function analyzeTestMetadata(
  sourceText: string,
  questions: ExtractedTestQuestion[],
  signal?: AbortSignal,
): Promise<{ name: string; description: string; score: number | null; maxScore: number; testDate: string | null; timeLimitMinutes: number | null }> {
  const systemPrompt = `You are an expert educational test analyzer.
Given source text from an exam paper and its extracted questions, extract or infer metadata for the test:
{
  "name": "Descriptive title for the test (e.g. Physics Midterm 2025)",
  "description": "Concise 1-sentence summary of covered topics",
  "score": <the total score earned as a number e.g. 85, or evaluate student answers to calculate total score out of maxScore>,
  "maxScore": <the maximum possible score as a number, defaulting to 100 or total points>,
  "testDate": <the date the test was taken in YYYY-MM-DD format if visible on the paper, otherwise null>,
  "timeLimitMinutes": <allocated duration/time limit in minutes if printed on paper e.g. 60, 90, 120, or null>
}
Rules:
- Infer the name from headings, titles, or the subject matter of the questions.
- ALWAYS provide "score" and "maxScore". If a total score is explicitly written on the paper (e.g. "85/100" or "Score: 85"), use that exact score. If no explicit total score is printed, but student answers ("userAnswer") are present, evaluate the student's answers against the correct answers and compute total score out of maxScore (e.g. scaled to 100 or total questions).
- Only set "testDate" if a date is explicitly printed on the paper; otherwise null.
- Set "timeLimitMinutes" if a time limit (e.g. "Time allowed: 1 Hour", "Time: 90 mins") is printed on the paper; otherwise null.`;

  const prompt = `Source text from the test paper:\n\n${sourceText.slice(0, 4000)}\n\nExtracted questions (${questions.length}):\n${JSON.stringify(questions.map((q) => ({ type: q.type, question: q.question, correctAnswer: q.correctAnswer, userAnswer: q.userAnswer, score: q.score })), null, 2)}`;
  const responseText = await callLLM('test', prompt, systemPrompt, undefined, undefined, signal);

  try {
    const cleaned = cleanJson(responseText);
    const parsed = JSON.parse(cleaned);
    if (typeof parsed === 'object' && parsed !== null) {
      return {
        name: typeof parsed.name === 'string' ? parsed.name : '',
        description: typeof parsed.description === 'string' ? parsed.description : '',
        score: typeof parsed.score === 'number' ? parsed.score : (typeof parsed.score === 'string' && parsed.score.trim() !== '' && !isNaN(Number(parsed.score)) ? Number(parsed.score) : null),
        maxScore: typeof parsed.maxScore === 'number' ? parsed.maxScore : (typeof parsed.maxScore === 'string' && parsed.maxScore.trim() !== '' && !isNaN(Number(parsed.maxScore)) ? Number(parsed.maxScore) : 100),
        testDate: typeof parsed.testDate === 'string' && parsed.testDate ? parsed.testDate : null,
        timeLimitMinutes: typeof parsed.timeLimitMinutes === 'number' ? parsed.timeLimitMinutes : (typeof parsed.timeLimitMinutes === 'string' && parsed.timeLimitMinutes.trim() !== '' && !isNaN(Number(parsed.timeLimitMinutes)) ? Number(parsed.timeLimitMinutes) : null),
      };
    }
    throw new Error("Response was not a JSON object.");
  } catch (e) {
    console.error("Failed to analyze test metadata:", responseText, e);
    throw new Error("AI failed to analyze the test metadata. Please try again.");
  }
}

/**
 * AI automatically completes all fields for a test question set:
 * populates missing correct answers, fills user answers if detectable,
 * computes/grades total score, and generates test metadata (name, description).
 */
export async function autoFillAndGradeTestForm(
  questions: { type: string; question: string; options?: string[]; correctAnswer?: string; userAnswer?: string; score?: number | null; mathWork?: string }[],
  sourceText?: string,
  signal?: AbortSignal,
): Promise<{
  name: string;
  description: string;
  score: number | null;
  maxScore: number;
  testDate: string | null;
  timeLimitMinutes: number | null;
  questions: { type: string; question: string; options?: string[]; correctAnswer: string; userAnswer: string; score: number | null; mathWork: string }[];
}> {
  const systemPrompt = `You are an expert educational AI assistant.
Given a list of exam/test questions (and optional source text), perform a complete auto-fill and grading analysis:
1. Ensure every question has a valid "correctAnswer". If missing, solve the question and provide the correct answer.
2. Preserve or refine "userAnswer" for each question.
3. For mathematical or equation questions (or questions of type "maths"), provide or refine the step-by-step mathematical working out, calculations, or derivations in "mathWork".
4. Grade each individual question: calculate a "score" for each question (e.g., 100 for correct, 0 for incorrect, partial score for partial credit, or point value out of 100).
5. Calculate the student's total test "score" and "maxScore" (e.g., sum of question scores or scaled to 100).
6. Generate a concise, descriptive test "name" (e.g., 'Physics Quiz 2') and a brief "description".
7. Infer "testDate" (YYYY-MM-DD) if mentioned, or null.
8. Infer "timeLimitMinutes" (allocated duration in minutes, e.g. 60 or 90) if printed on paper, or null.

Output ONLY a JSON object. Do not include conversational text or markdown code blocks.
Object structure:
{
  "name": "Test Name",
  "description": "Short description",
  "score": <number or null for total test score>,
  "maxScore": <number, e.g. 100 or total points>,
  "testDate": "YYYY-MM-DD" or null,
  "timeLimitMinutes": <number allocated duration in minutes, e.g. 60, or null>,
  "questions": [
    {
      "type": "multiple-choice" | "short-answer" | "long-answer" | "true-false" | "maths",
      "question": "Question text",
      "options": ["A", "B", ...],
      "correctAnswer": "Correct answer",
      "userAnswer": "User answer",
      "score": <number or null, score/points for this specific question>,
      "mathWork": "Step-by-step math working out or derivation"
    }
  ]
}`;

  const prompt = `Please complete auto-fill and grade analysis for this test form:\n${sourceText ? `Source Text:\n${sourceText.slice(0, 3000)}\n\n` : ''}Questions:\n${JSON.stringify(questions, null, 2)}`;
  const responseText = await callLLM('test', prompt, systemPrompt, undefined, undefined, signal);

  try {
    const cleaned = cleanJson(responseText);
    const parsed = JSON.parse(cleaned);
    if (typeof parsed === 'object' && parsed !== null && Array.isArray(parsed.questions)) {
      return {
        name: typeof parsed.name === 'string' ? parsed.name : '',
        description: typeof parsed.description === 'string' ? parsed.description : '',
        score: typeof parsed.score === 'number' ? parsed.score : (typeof parsed.score === 'string' && parsed.score.trim() !== '' && !isNaN(Number(parsed.score)) ? Number(parsed.score) : null),
        maxScore: typeof parsed.maxScore === 'number' ? parsed.maxScore : (typeof parsed.maxScore === 'string' && parsed.maxScore.trim() !== '' && !isNaN(Number(parsed.maxScore)) ? Number(parsed.maxScore) : 100),
        testDate: typeof parsed.testDate === 'string' && parsed.testDate ? parsed.testDate : null,
        timeLimitMinutes: typeof parsed.timeLimitMinutes === 'number' ? parsed.timeLimitMinutes : (typeof parsed.timeLimitMinutes === 'string' && parsed.timeLimitMinutes.trim() !== '' && !isNaN(Number(parsed.timeLimitMinutes)) ? Number(parsed.timeLimitMinutes) : null),
        questions: parsed.questions.map((q: any) => ({
          type: q.type || 'short-answer',
          question: q.question || '',
          options: Array.isArray(q.options) ? q.options : [],
          correctAnswer: q.correctAnswer || '',
          userAnswer: q.userAnswer || '',
          score: typeof q.score === 'number' ? q.score : (typeof q.score === 'string' && q.score.trim() !== '' && !isNaN(Number(q.score)) ? Number(q.score) : null),
          mathWork: q.mathWork || '',
        })),
      };
    }
    throw new Error("Response was not a valid JSON object.");
  } catch (e) {
    console.error("Failed autoFillAndGradeTestForm:", responseText, e);
    throw new Error("AI failed to auto-fill all test fields. Please try again.");
  }
}

export interface FullTestAnalysisResult {
  summary: string;
  strengths: string;
  weaknesses: string;
  recommendations: string;
  calculatedScore: number;
  maxScore: number;
  errors: {
    questionId?: string;
    questionText: string;
    userAnswer: string;
    correctAnswer: string;
    errorReason: string;
    score: number;
  }[];
}

/**
 * Perform deep AI analysis of a test: evaluates performance, calculates overall score,
 * generates breakdown summary with strengths/weaknesses, and identifies specific errors made.
 */
export async function analyzeTestWithAI(
  testName: string,
  subjectName: string,
  questions: { id?: string; type: string; question: string; options?: string[] | null; correctAnswer?: string | null; userAnswer?: string | null; score?: number | null; mathWork?: string | null }[],
): Promise<FullTestAnalysisResult> {
  const systemPrompt = `You are an expert AI educational tutor and diagnostic evaluator analyzing a completed student test titled "${testName}" in the subject "${subjectName}".
Analyze the questions, correct answers, student answers, and question scores.

Perform a thorough diagnostic review and output ONLY a JSON object with this structure:
{
  "summary": "Concise 2-3 sentence overview of overall student performance on this test.",
  "strengths": "1-2 bullet points or sentences highlighting what concepts the student mastered.",
  "weaknesses": "1-2 bullet points or sentences highlighting key misconception areas or topic gaps.",
  "recommendations": "Actionable, concrete study advice and next steps for improvement.",
  "calculatedScore": <number total score earned by student on this test, e.g. 75>,
  "maxScore": <number total possible points, e.g. 100>,
  "errors": [
    {
      "questionId": "ID of question if provided, or empty string",
      "questionText": "Full question prompt",
      "userAnswer": "The student's incorrect or partial answer",
      "correctAnswer": "The official correct answer",
      "errorReason": "Clear, encouraging 1-2 sentence explanation of WHY the answer was incorrect or incomplete, what concept was missed, and how to solve it correctly.",
      "score": <score earned for this specific question, e.g. 0 or partial points>
    }
  ]
}

Rules:
- Include in "errors" array ANY question where the student made a mistake, earned < 100% credit, left it blank, or gave an incorrect/incomplete response.
- Provide constructive, clear, and encouraging "errorReason" explanation for each mistake.
- Output strictly valid JSON without markdown wrapping.`;

  const prompt = `Test Title: ${testName}\nSubject: ${subjectName}\nQuestions and Student Responses:\n${JSON.stringify(questions, null, 2)}`;
  const responseText = await callLLM('test', prompt, systemPrompt);

  try {
    const cleaned = cleanJson(responseText);
    const parsed = JSON.parse(cleaned);
    if (typeof parsed === 'object' && parsed !== null) {
      return {
        summary: typeof parsed.summary === 'string' ? parsed.summary : 'Test analysis completed.',
        strengths: typeof parsed.strengths === 'string' ? parsed.strengths : '',
        weaknesses: typeof parsed.weaknesses === 'string' ? parsed.weaknesses : '',
        recommendations: typeof parsed.recommendations === 'string' ? parsed.recommendations : '',
        calculatedScore: typeof parsed.calculatedScore === 'number' ? parsed.calculatedScore : 0,
        maxScore: typeof parsed.maxScore === 'number' ? parsed.maxScore : 100,
        errors: Array.isArray(parsed.errors)
          ? parsed.errors.map((e: any) => ({
              questionId: e.questionId || '',
              questionText: e.questionText || '',
              userAnswer: e.userAnswer || '',
              correctAnswer: e.correctAnswer || '',
              errorReason: e.errorReason || 'Incorrect response.',
              score: typeof e.score === 'number' ? e.score : 0,
            }))
          : [],
      };
    }
    throw new Error("Invalid JSON structure returned by AI.");
  } catch (e) {
    console.error("Failed analyzeTestWithAI:", responseText, e);
    throw new Error("AI failed to analyze the test. Please try again.");
  }
}

export interface GeneratedMockQuestion {
  type: TestQuestionType;
  question: string;
  options?: string[];
  correctAnswer: string;
}

/**
 * Generate a Variable Variation Mock Test:
 * Takes an existing test paper and creates a new version where numbers, equations, values,
 * names, and parameters are mutated while preserving problem-solving logic.
 */
export async function generateVariableVariationTest(
  testName: string,
  subjectName: string,
  questions: { type: string; question: string; options?: string[] | null; correctAnswer?: string | null }[],
  topicFocus?: string,
): Promise<{ title: string; questions: GeneratedMockQuestion[] }> {
  const systemPrompt = `You are an expert test creator and exam paper generator.
Given a past test paper "${testName}" in "${subjectName}", generate a NEW variant exam paper.

Instructions:
1. Change numbers, values, units, variable names, and parameters across all questions.
2. Ensure mathematical, scientific, and logical correctness of all new values and official solutions.
3. Keep the same structure and difficulty level as the original test.
${topicFocus ? `4. Focus specifically on the topic area: "${topicFocus}".` : ''}

Output ONLY a JSON object:
{
  "title": "${testName} (Variant Edition)",
  "questions": [
    {
      "type": "multiple-choice" | "short-answer" | "long-answer" | "true-false" | "maths",
      "question": "Newly mutated question prompt with new variables/values",
      "options": ["Option A", "Option B", "Option C", "Option D"] (only if multiple-choice),
      "correctAnswer": "Correct answer corresponding to the mutated values"
    }
  ]
}`;

  const prompt = `Original Questions:\n${JSON.stringify(questions, null, 2)}`;
  const responseText = await callLLM('test', prompt, systemPrompt);

  try {
    const cleaned = cleanJson(responseText);
    const parsed = JSON.parse(cleaned);
    if (typeof parsed === 'object' && parsed !== null && Array.isArray(parsed.questions)) {
      return {
        title: typeof parsed.title === 'string' ? parsed.title : `${testName} (Variant)`,
        questions: parsed.questions.map((q: any) => ({
          type: (q.type as TestQuestionType) || 'short-answer',
          question: q.question || '',
          options: Array.isArray(q.options) ? q.options : undefined,
          correctAnswer: q.correctAnswer || '',
        })),
      };
    }
    throw new Error("Invalid mock test JSON structure.");
  } catch (e) {
    console.error("Failed generateVariableVariationTest:", responseText, e);
    throw new Error("AI failed to generate variable variation test. Please try again.");
  }
}

/**
 * Generate a Flashcard-Based Mock Exam (mimicking past test structure):
 * Uses flashcard concepts/definitions and past exam question formats to build a brand new mock test.
 */
export async function generateFlashcardMimicMock(
  subjectName: string,
  topicFocus: string,
  flashcards: { front: string; back: string }[],
  exemplarQuestions?: { type: string; question: string }[],
): Promise<{ title: string; questions: GeneratedMockQuestion[] }> {
  const systemPrompt = `You are an expert exam designer.
Given a study topic "${topicFocus}" in subject "${subjectName}", and flashcards (front/back concepts), generate a realistic, rigorous mock exam.

${exemplarQuestions && exemplarQuestions.length > 0 ? `Mimic the question types and structural format of past exam questions:\n${JSON.stringify(exemplarQuestions.slice(0, 5), null, 2)}` : ''}

Rules:
- Create 5 to 10 exam questions testing the flashcard concepts and topic "${topicFocus}".
- Include a mix of question types (multiple-choice, short-answer, maths, true-false).
- Provide accurate official "correctAnswer" for each question.

Output ONLY a JSON object:
{
  "title": "${topicFocus || subjectName} AI Mock Exam",
  "questions": [
    {
      "type": "multiple-choice" | "short-answer" | "long-answer" | "true-false" | "maths",
      "question": "Question text",
      "options": ["A", "B", ...] (for multiple-choice),
      "correctAnswer": "Official correct answer"
    }
  ]
}`;

  const prompt = `Topic: ${topicFocus}\nSubject: ${subjectName}\nFlashcards:\n${JSON.stringify(flashcards.slice(0, 20), null, 2)}`;
  const responseText = await callLLM('test', prompt, systemPrompt);

  try {
    const cleaned = cleanJson(responseText);
    const parsed = JSON.parse(cleaned);
    if (typeof parsed === 'object' && parsed !== null && Array.isArray(parsed.questions)) {
      return {
        title: typeof parsed.title === 'string' ? parsed.title : `${topicFocus || subjectName} Mock Exam`,
        questions: parsed.questions.map((q: any) => ({
          type: (q.type as TestQuestionType) || 'short-answer',
          question: q.question || '',
          options: Array.isArray(q.options) ? q.options : undefined,
          correctAnswer: q.correctAnswer || '',
        })),
      };
    }
    throw new Error("Invalid mock test JSON structure.");
  } catch (e) {
    console.error("Failed generateFlashcardMimicMock:", responseText, e);
    throw new Error("AI failed to generate mock exam from flashcards. Please try again.");
  }
}

/**
 * Extract or generate a diagram image for a flashcard based on user prompt and optional notes context.
 * Returns a compressed WebP Data URL.
 */
export async function extractDiagramWithAI(
  diagramName: string,
  notesText?: string
): Promise<string> {
  const systemPrompt = `You are an expert technical illustrator and diagram designer.
Given a requested diagram concept "${diagramName}" and optional study notes, generate a clean, clear, visually beautiful SVG diagram.

Rules:
- Output ONLY valid raw SVG XML code starting with <svg> and ending with </svg>.
- Do not wrap in markdown codeblocks (no \`\`\`xml or \`\`\`svg).
- Use clear labels, vibrant harmonious colors suitable for modern study cards (dark/light theme friendly, e.g., #3b82f6, #10b981, #f59e0b, #ef4444, #8b5cf6).
- Include crisp text labels using standard sans-serif font (Arial, system-ui).
- Set width="800" height="500" viewBox="0 0 800 500" with a clean background rect (#1e293b or #ffffff).`;

  const prompt = `Diagram Request: ${diagramName}\nStudy Notes Context: ${notesText || "None provided"}`;
  const responseText = await callLLM('scan', prompt, systemPrompt);

  // Extract raw SVG string
  let svgMatch = responseText.match(/<svg[\s\S]*?<\/svg>/i);
  let svgString = svgMatch ? svgMatch[0] : "";

  if (!svgString) {
    // Fallback: wrap raw response if it missed svg tag
    svgString = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500" viewBox="0 0 800 500">
      <rect width="800" height="500" fill="#1e293b"/>
      <text x="400" y="250" fill="#f8fafc" font-size="24" text-anchor="middle" font-family="sans-serif">${diagramName}</text>
    </svg>`;
  }

  // Convert SVG string to a WebP Data URL
  const svgBlob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
  const objectUrl = URL.createObjectURL(svgBlob);

  try {
    const webpDataUrl = await convertToWebP(objectUrl, 0.9, 1000);
    URL.revokeObjectURL(objectUrl);
    return webpDataUrl;
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    console.error("Failed svgToWebP conversion:", err);
    throw new Error("Failed to process diagram image into WebP format.");
  }
}

// ============================================================================
// DIAGRAM DETECTION, PDF EXTRACTION & DRAWING EVALUATION
// ============================================================================

export interface DetectedDiagramInfo {
  title: string;
  description: string;
  labels: DiagramLabel[];
  wasAutoFilled?: boolean;
}

export interface DiagramLabelContextHint {
  title?: string;
  notes?: string;
  pageText?: string;
  /** Optional boxes already placed on the diagram whose label names are empty or need AI auto-filling */
  existingBoxes?: {
    id: string;
    number: number;
    text?: string;
    box_2d: [number, number, number, number];
  }[];
}

function normalizeBox2d(raw: any): [number, number, number, number] | null {
  if (!Array.isArray(raw) || raw.length !== 4) return null;
  const nums = raw.map((v) => Number(v));
  if (nums.some((n) => !Number.isFinite(n))) return null;

  let [ymin, xmin, ymax, xmax] = nums;
  // Auto-scale 0..1 normalized floats
  if (ymax <= 1 && xmax <= 1 && ymin >= 0 && xmin >= 0 && (ymax > 0 || xmax > 0)) {
    ymin *= 1000;
    xmin *= 1000;
    ymax *= 1000;
    xmax *= 1000;
  } else if (ymax <= 100 && xmax <= 100 && (ymax > 1 || xmax > 1)) {
    // Auto-scale 0..100 percentages ONLY if all coords look like 0..100 percentages and none exceed 100
    // Wait: a label near the top-left of a 0..1000 image can also have ymax<=100 && xmax<=100!
    // So do NOT blindly multiply small boxes in the top-left corner; keep 0..1000 explicit in prompt.
  }

  if (ymin > ymax) [ymin, ymax] = [ymax, ymin];
  if (xmin > xmax) [xmin, xmax] = [xmax, xmin];

  ymin = Math.max(0, Math.min(995, Math.round(ymin)));
  xmin = Math.max(0, Math.min(995, Math.round(xmin)));
  ymax = Math.max(ymin + 12, Math.min(1000, Math.round(ymax)));
  xmax = Math.max(xmin + 16, Math.min(1000, Math.round(xmax)));

  return [ymin, xmin, ymax, xmax];
}

function parseJsonObjectLoose(responseText: string): any {
  const candidates = extractBalancedCandidates(responseText, "{", "}");
  const parsed = tryParseJsonCandidates(candidates);
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    return parsed;
  }
  // Sometimes a model wraps the single object inside a 1-element JSON array: [{ ... }]
  const arrCandidates = extractBalancedCandidates(responseText, "[", "]");
  const parsedArr = tryParseJsonCandidates(arrCandidates);
  if (Array.isArray(parsedArr) && parsedArr.length > 0 && typeof parsedArr[0] === "object") {
    return parsedArr[0];
  }
  throw new Error("AI response was not valid JSON.");
}

function parseJsonArrayLoose(responseText: string): any[] {
  const arrCandidates = extractBalancedCandidates(responseText, "[", "]");
  const parsedArr = tryParseJsonCandidates(arrCandidates);
  if (Array.isArray(parsedArr)) {
    return parsedArr;
  }
  const objCandidates = extractBalancedCandidates(responseText, "{", "}");
  const parsedObj = tryParseJsonCandidates(objCandidates);
  if (parsedObj && typeof parsedObj === "object") {
    if (Array.isArray(parsedObj.diagrams)) return parsedObj.diagrams;
    if (Array.isArray(parsedObj.items)) return parsedObj.items;
    if (Array.isArray(parsedObj.results)) return parsedObj.results;
  }
  return [];
}

function isPlaceholderOrBlankLabel(rawText: string): boolean {
  const t = rawText.trim();
  if (!t) return true;
  // Underscores, question marks, dashes, or "blank" / "empty"
  if (/^[_\-?.…\s]+$/.test(t)) return true;
  if (/^(blank|empty|label\s*\d*|part\s*[a-z0-9]*|\?\?+)$/i.test(t)) return true;
  return false;
}

/**
 * Inspects a single diagram image and detects its title, summary description, and all part labels
 * with normalized 0..1000 bounding boxes [ymin, xmin, ymax, xmax].
 * If the diagram is empty/unlabeled (blank boxes, blank lines, leader arrows without text, single-letter/number
 * quiz markers like A/B/C or 1/2/3, or a completely unannotated figure), AI automatically infers and fills in
 * the accurate scientific/educational label names!
 */
export async function detectDiagramLabelsWithAI(
  imageSource: string,
  explicitMimeType?: string,
  signal?: AbortSignal,
  contextHint?: DiagramLabelContextHint
): Promise<DetectedDiagramInfo> {
  let base64 = imageSource;
  let mimeType = explicitMimeType || "image/webp";

  if (
    imageSource.startsWith("data:") ||
    imageSource.startsWith("media://") ||
    imageSource.startsWith("http") ||
    imageSource.startsWith("asset:")
  ) {
    const resolved = await resolveImageToBase64(imageSource);
    base64 = resolved.base64;
    mimeType = resolved.mimeType;
  }

  const hasExistingBoxesToFill =
    Array.isArray(contextHint?.existingBoxes) &&
    contextHint!.existingBoxes.some((b) => isPlaceholderOrBlankLabel(b.text || ""));

  const existingBoxesInstruction = hasExistingBoxesToFill
    ? `\nUSER-MARKED BOXES TO AUTO-FILL:
The user already marked specific [ymin, xmin, ymax, xmax] boxes on this diagram (some with empty text):
${JSON.stringify(
  contextHint!.existingBoxes!.map((b) => ({
    number: b.number,
    existingText: b.text || "",
    box_2d: b.box_2d,
  }))
)}
You MUST include an entry for each of these user-marked boxes (keeping their exact "box_2d" coordinates and preserving any non-empty valid "existingText", while inferring and filling in the accurate part name for every empty/placeholder box with "auto_filled": true). You may also append any additional important labels on the diagram if obvious.`
    : "";

  const systemPrompt = `You are an expert educational vision AI specialized in scientific, anatomical, geographical, mathematical, engineering, and academic diagrams.
Analyze the provided diagram image (and any optional surrounding page/title context):
1. Determine a clear, concise "title" for the diagram.
2. Write a 1-2 sentence educational "description" summarizing what the diagram illustrates.
3. Extract OR AUTO-FILL every part label on the diagram using normalized 0..1000 integer coordinates [ymin, xmin, ymax, xmax] ([0,0] = top-left, [1000,1000] = bottom-right):
   - CASE A (Already Labeled): If text callouts/labels are printed on the diagram, set "text" to the exact label name, set "box_2d" tightly covering ONLY that label's text characters, and set "auto_filled": false.
   - CASE B (Empty / Worksheet / Fill-in-the-Blank Diagram): Often diagrams have empty boxes, blank lines (____), leader lines/arrows with no words, question marks, or quiz placeholder markers (like "A", "B", "C" or "1", "2", "3" instead of the actual part name).
     * NEVER return empty text, underscores, or bare placeholder letters/numbers ("A", "B", "1", "2", "?") as "text"!
     * Follow each leader line, arrow, blank box, or placeholder marker to the structure/component/process it points to, use your domain knowledge (and optional context) to determine the accurate scientific/educational name of that part, set "text" to that real part name, set "box_2d" over the blank box / blank line / placeholder marker, and set "auto_filled": true!
   - CASE C (Completely Unannotated Illustration): If the diagram has NO text labels and NO blank boxes/arrows at all, identify the 3 to 8 most important distinct parts/structures visible in the drawing, set "text" to each part's accurate name, place a compact "box_2d" (roughly 40x110 in 0..1000 units) directly on or immediately beside each structure, and set "auto_filled": true!
   - CASE D (Partially Labeled): If some parts are printed and other boxes/arrows are blank, extract the printed ones ("auto_filled": false) AND infer & fill in all blank ones ("auto_filled": true)!${existingBoxesInstruction}

Output ONLY a valid JSON object (no markdown fences):
{
  "title": "Diagram Title",
  "description": "Concise explanation of the diagram and its components.",
  "labels": [
    { "text": "Accurate Part Name", "box_2d": [ymin, xmin, ymax, xmax], "auto_filled": false }
  ]
}`;

  const contextLines: string[] = [];
  if (contextHint?.title?.trim()) contextLines.push(`Known Title/Topic: ${contextHint.title.trim()}`);
  if (contextHint?.notes?.trim()) contextLines.push(`Notes: ${contextHint.notes.trim()}`);
  if (contextHint?.pageText?.trim()) {
    contextLines.push(`Surrounding PDF Page Text (for context):\n${contextHint.pageText.trim().slice(0, 2000)}`);
  }

  const prompt = `Detect all diagram labels (and automatically infer & fill in any blank/unlabeled boxes, arrows, placeholders, or unannotated parts) with 0..1000 [ymin, xmin, ymax, xmax] bounding boxes.${
    contextLines.length > 0 ? `\n\n${contextLines.join("\n")}` : ""
  }`;

  const responseText = await callLLM(
    "scan",
    prompt,
    systemPrompt,
    base64,
    mimeType,
    signal,
    undefined,
    { jsonMode: "object", maxOutputTokens: 4096 }
  );
  const parsed = parseJsonObjectLoose(responseText);

  const rawLabels = Array.isArray(parsed?.labels) ? parsed.labels : [];
  const labels: DiagramLabel[] = rawLabels
    .filter(
      (l: any) =>
        l &&
        typeof l.text === "string" &&
        l.text.trim().length > 0 &&
        !isPlaceholderOrBlankLabel(l.text)
    )
    .map((l: any, idx: number) => ({
      id: `lbl-${Date.now()}-${idx + 1}`,
      number: idx + 1,
      text: l.text.trim(),
      box_2d: normalizeBox2d(l.box_2d),
      ...(l.auto_filled ? { auto_filled: true } : {}),
    }));

  const wasAutoFilled = labels.some((l) => Boolean(l.auto_filled));

  return {
    title: typeof parsed?.title === "string" && parsed.title.trim() ? parsed.title.trim() : "Diagram",
    description:
      typeof parsed?.description === "string" && parsed.description.trim()
        ? parsed.description.trim()
        : labels.length > 0
        ? `Key labels: ${labels.map((l) => l.text).join(", ")}`
        : "Visual study diagram",
    labels,
    wasAutoFilled,
  };
}

export interface ExtractPdfDiagramsOptions {
  customInstructions?: string;
  startPage?: number;
  endPage?: number;
  signal?: AbortSignal;
  onProgress?: (currentPage: number, totalPages: number, foundSoFar: number, message: string) => void;
}

/**
 * Scans pages of a PDF document using Vision AI, crops every educational diagram/figure/chart
 * into a standalone WebP image, detects each diagram's labels & mask boxes, and returns ready-to-import cards.
 */
export async function extractAllDiagramsFromPdfWithAI(
  pdfArrayBuffer: ArrayBuffer | ArrayBufferLike | Uint8Array,
  pdfExtraction?: { pageCount: number; pages: { pageNumber: number; text: string }[] } | null,
  options?: ExtractPdfDiagramsOptions
): Promise<PdfGeneratedFlashcard[]> {
  const { openPdfRenderer } = await import("./pdf");
  const renderer = await openPdfRenderer(pdfArrayBuffer);
  const totalPages = renderer.pageCount;
  const startP = Math.max(1, Math.min(totalPages, options?.startPage || 1));
  const endP = Math.max(startP, Math.min(totalPages, options?.endPage || totalPages));

  const results: PdfGeneratedFlashcard[] = [];
  let lastApiError: Error | null = null;
  let successfulPageCalls = 0;

  const customNote = options?.customInstructions?.trim()
    ? `\nUser guidance: ${options.customInstructions.trim()}`
    : "";

  const pageDetectSystemPrompt = `You are an expert academic document analyzer with computer vision.
Examine this PDF page image and identify ALL distinct educational diagrams, figures, charts, graphs, anatomical illustrations, circuits, chemical structures, or visual schemas on the page—INCLUDING blank, unlabeled, or fill-in-the-blank worksheet diagrams!
Rules:
- Ignore plain paragraphs of text, tables that are purely text, page headers/footers, decorative borders, and tiny company/school logos.
- If there are NO diagrams or visual figures on this page, output an empty JSON array: []
- For each diagram on the page, return its bounding box "box_2d": [ymin, xmin, ymax, xmax] in 0..1000 integer coordinates encompassing the entire diagram AND its callout labels or blank label boxes/lines (exclude long paragraph captions underneath if possible).${customNote}

Output ONLY a JSON array (no markdown fences):
[
  {
    "title": "Descriptive title of the diagram (e.g. Structure of a Nephron)",
    "description": "1-2 sentence explanation of what this diagram shows",
    "tags": "diagram, pdf",
    "box_2d": [ymin, xmin, ymax, xmax]
  }
]`;

  try {
    for (let pageNum = startP; pageNum <= endP; pageNum++) {
      if (options?.signal?.aborted) {
        break;
      }

      options?.onProgress?.(
        pageNum,
        endP,
        results.length,
        `Scanning page ${pageNum} of ${endP} for diagrams (${results.length} found so far)...`
      );

      const pageImageWebP = await renderer.renderPageToWebP(pageNum, 2.0);
      if (options?.signal?.aborted) break;

      const pageBase64 = pageImageWebP.replace(/^data:image\/[a-z]+;base64,/, "");
      const pageText = pdfExtraction?.pages.find((p) => p.pageNumber === pageNum)?.text || "";

      let detectedOnPage: any[] = [];
      try {
        const resp = await callLLM(
          "scan",
          `Page ${pageNum} of ${totalPages}.${pageText ? `\nPage text context (for reference):\n${pageText.slice(0, 2500)}` : ""}`,
          pageDetectSystemPrompt,
          pageBase64,
          "image/webp",
          options?.signal,
          undefined,
          { jsonMode: "array", maxOutputTokens: 4096 }
        );
        successfulPageCalls++;
        detectedOnPage = parseJsonArrayLoose(resp);
      } catch (err: any) {
        if (err?.name === "AbortError" || options?.signal?.aborted) break;
        const msg = err?.message || String(err);
        // Immediately fail fast on configuration / authentication / non-vision model errors
        if (
          msg.includes("not configured") ||
          msg.includes("401") ||
          msg.includes("403") ||
          msg.toLowerCase().includes("image_url") ||
          msg.toLowerCase().includes("vision") ||
          msg.toLowerCase().includes("multimodal")
        ) {
          throw err;
        }
        lastApiError = err instanceof Error ? err : new Error(msg);
        console.warn(`Diagram scan skipped/failed on page ${pageNum}:`, err);
        continue;
      }

      for (const item of detectedOnPage) {
        if (options?.signal?.aborted) break;
        const box = normalizeBox2d(item?.box_2d);
        if (!box) continue;

        // Reject implausibly tiny boxes (< 4% width or height)
        if (box[2] - box[0] < 40 || box[3] - box[1] < 40) continue;

        try {
          const croppedWebP = await cropWebPImageWithPadding(pageImageWebP, box, 16, 0.90);
          let title =
            typeof item.title === "string" && item.title.trim()
              ? item.title.trim()
              : `Diagram (Page ${pageNum})`;
          let description =
            typeof item.description === "string" && item.description.trim()
              ? item.description.trim()
              : "Extracted PDF diagram";
          let diagramDataJson: string | null = null;

          // Detect precise label mask boxes inside the cropped diagram image (and auto-fill if blank!)
          try {
            options?.onProgress?.(
              pageNum,
              endP,
              results.length,
              `Detecting & auto-filling labels inside "${title}" (Page ${pageNum}/${endP})...`
            );
            const labelInfo = await detectDiagramLabelsWithAI(
              croppedWebP,
              "image/webp",
              options?.signal,
              {
                title,
                notes: description,
                pageText,
              }
            );
            if (labelInfo.labels.length > 0) {
              diagramDataJson = serializeDiagramData({ labels: labelInfo.labels });
            }
            if ((!item.title || item.title === "Diagram") && labelInfo.title) {
              title = labelInfo.title;
            }
            if (!item.description && labelInfo.description) {
              description = labelInfo.description;
            }
          } catch (labelErr: any) {
            if (labelErr?.name === "AbortError" || options?.signal?.aborted) break;
            console.warn(
              "Label detection on cropped PDF diagram failed, saving diagram image anyway:",
              labelErr
            );
          }

          results.push({
            front: title,
            back: description,
            tags: item.tags || "diagram, pdf",
            sourceTerm: title,
            sourcePage: pageNum,
            sourceMode: "document",
            back_image_url: croppedWebP,
            diagram_data: diagramDataJson,
          });
        } catch (cropErr) {
          console.warn("Failed to crop detected PDF diagram:", cropErr);
        }
      }
    }
  } finally {
    await renderer.destroy();
  }

  if (successfulPageCalls === 0 && lastApiError) {
    throw lastApiError;
  }

  return results;
}

export interface DiagramLabelCheckItem {
  number: number;
  expected: string;
  userTyped: string;
  isMatch: boolean;
  comment?: string;
}

export interface DiagramEvaluationResult {
  overallScore: number;
  drawingScore: number;
  labelsScore: number;
  isCorrect: boolean;
  feedback: string;
  strengths: string[];
  missingOrIncorrect: string[];
  labelResults: DiagramLabelCheckItem[];
}

/**
 * Uses multimodal Vision AI to evaluate a student's drawn/photographed diagram
 * using STRICTLY 2 pictures:
 *   - Picture 1: The Reference Notes Diagram image (with any auto-filled worksheet labels composited onto it).
 *   - Picture 2: The Student's Drawn & Labeled Diagram image (sketch + dragged label callout boxes & pointer arrows, or photographed paper sketch).
 */
export async function evaluateDrawnDiagramWithAI(params: {
  diagramTitle: string;
  referenceImageUrl: string;
  userDrawingDataUrl: string;
  expectedLabels?: DiagramLabel[];
  signal?: AbortSignal;
}): Promise<DiagramEvaluationResult> {
  // Picture 1: Reference diagram from the notes
  const refImg = await resolveReferenceDiagramPictureToBase64(
    params.referenceImageUrl,
    params.expectedLabels
  );
  // Picture 2: Student's drawn + labeled diagram
  const userImg = await resolveImageToBase64(params.userDrawingDataUrl);

  const systemPrompt = `You are a supportive yet rigorous educational AI examiner grading a student's recalled diagram from memory by visually comparing ONLY TWO PICTURES:
- IMAGE 1 (NOTES REFERENCE): The official diagram from the student's notes.
- IMAGE 2 (STUDENT SUBMISSION): The student's recalled drawing (either sketched on a digital canvas with dragged white/blue label boxes and blue pointer arrows/dots, or drawn & labeled on paper).

GRADING RULES (compare IMAGE 2 strictly against IMAGE 1):
1. "drawingScore" (0 to 100): Does the student's sketch in IMAGE 2 capture the key components, structural layout, connections/arrows, and relative positions shown in IMAGE 1? Do NOT penalize rough artistic handwriting or imperfect freehand lines—reward conceptual & structural accuracy!
2. "labelsScore" (0 to 100):
   - Identify every label / annotated part visible in IMAGE 1 (the notes diagram).
   - Visually inspect IMAGE 2 to check whether the student included each label (via dragged label boxes + blue pointer arrows/dots, or handwritten labels) AND pointed/placed it on the CORRECT structure in their drawing!
   - Accept minor spelling variations or standard scientific synonyms.
   - If a label from IMAGE 1 is missing in IMAGE 2, or if the student wrote the right word in IMAGE 2 but pointed/placed it at the WRONG structure, mark that label's "isMatch": false and explain why in "comment" and "missingOrIncorrect".
   - If IMAGE 1 has no text labels at all, set "labelsScore" equal to "drawingScore" and "labelResults": [].
3. "overallScore" (0 to 100): Weighted overall mastery score (~60% drawing structure + ~40% label recall & accurate spatial pointing when IMAGE 1 has labels; 100% drawing structure if IMAGE 1 has no labels).
4. Set "isCorrect": true if overallScore >= 75, else false.
5. In "labelResults", include one entry for EVERY label visible in IMAGE 1 so the student can see which labels from their notes they nailed and which ones they missed or mispointed.

Output ONLY a valid JSON object (no markdown fences):
{
  "overallScore": 85,
  "drawingScore": 82,
  "labelsScore": 90,
  "isCorrect": true,
  "feedback": "2-3 encouraging, specific sentences comparing their drawing and placed labels against the notes diagram.",
  "strengths": ["Specific structural part, connection, or accurately pointed label"],
  "missingOrIncorrect": ["Specific missing component, missing label, or label pointed at the wrong part"],
  "labelResults": [
    {
      "number": 1,
      "expected": "Label from Notes (IMAGE 1)",
      "userTyped": "Matching Label seen on Student Drawing (IMAGE 2) or empty string if missing",
      "isMatch": true,
      "comment": "Brief note on spatial pointer accuracy, synonym, or why missing/misplaced"
    }
  ]
}`;

  const prompt = `Visually compare IMAGE 2 (the student's drawn & labeled diagram) directly against IMAGE 1 (the reference diagram from the notes for "${params.diagramTitle}") using ONLY these 2 pictures, and return the JSON evaluation.`;

  const diagramEvalGeminiSchema = {
    type: "OBJECT",
    properties: {
      overallScore: { type: "INTEGER" },
      drawingScore: { type: "INTEGER" },
      labelsScore: { type: "INTEGER" },
      isCorrect: { type: "BOOLEAN" },
      feedback: { type: "STRING" },
      strengths: { type: "ARRAY", items: { type: "STRING" } },
      missingOrIncorrect: { type: "ARRAY", items: { type: "STRING" } },
      labelResults: {
        type: "ARRAY",
        items: {
          type: "OBJECT",
          properties: {
            number: { type: "INTEGER" },
            expected: { type: "STRING" },
            userTyped: { type: "STRING" },
            isMatch: { type: "BOOLEAN" },
            comment: { type: "STRING" },
          },
          required: ["number", "expected", "userTyped", "isMatch"],
        },
      },
    },
    required: [
      "overallScore",
      "drawingScore",
      "labelsScore",
      "isCorrect",
      "feedback",
      "strengths",
      "missingOrIncorrect",
      "labelResults",
    ],
  };

  let parsed: any = null;
  let lastRawText = "";

  // Up to 2 attempts: constrained JSON mode first, plus 1 automatic strict-JSON retry if a local/non-constrained VLM returned unparseable output
  for (let attempt = 0; attempt < 2; attempt++) {
    const attemptPrompt =
      attempt === 0
        ? prompt
        : `${prompt}\n\nCRITICAL: Your entire response MUST be a single valid RFC8259 JSON object starting with { and ending with }. Do NOT output markdown fences, thoughts, or any prose outside the JSON object.`;

    lastRawText = await callLLM(
      "validate",
      attemptPrompt,
      systemPrompt,
      refImg.base64,
      refImg.mimeType,
      params.signal,
      [userImg],
      {
        jsonMode: "object",
        geminiSchema: diagramEvalGeminiSchema,
        maxOutputTokens: 4096,
      }
    );

    try {
      parsed = parseJsonObjectLoose(lastRawText);
      if (parsed && typeof parsed === "object") {
        break;
      }
    } catch (parseErr) {
      console.warn(`Diagram AI JSON parse attempt ${attempt + 1} failed:`, parseErr, lastRawText);
    }
  }

  // Last-resort prose salvage if a small local VLM replied in plain English despite both JSON prompts
  if (!parsed || typeof parsed !== "object") {
    const plain = stripReasoningAndFences(lastRawText);
    const pctMatch = plain.match(/(\d{1,3})\s*(?:%|\/\s*100)/);
    const scoreGuess = pctMatch ? Math.max(0, Math.min(100, Number(pctMatch[1]))) : 70;
    parsed = {
      overallScore: scoreGuess,
      drawingScore: scoreGuess,
      labelsScore: scoreGuess,
      isCorrect: scoreGuess >= 75,
      feedback: plain.slice(0, 360) || "AI finished comparing your drawing against the reference diagram.",
      strengths: [],
      missingOrIncorrect: [],
      labelResults: [],
    };
  }

  const parseNum = (v: any): number | undefined => {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string") {
      const m = v.match(/-?\d+(\.\d+)?/);
      if (m) return Number(m[0]);
    }
    return undefined;
  };
  const clamp = (v: any, fallback: number) => {
    const n = parseNum(v);
    return n !== undefined ? Math.max(0, Math.min(100, Math.round(n))) : fallback;
  };

  const drawingScore = clamp(parsed?.drawingScore, 70);
  const labelsScore = clamp(parsed?.labelsScore, drawingScore);

  const labelResults: DiagramLabelCheckItem[] = Array.isArray(parsed?.labelResults)
    ? parsed.labelResults
        .filter((r: any) => r && typeof r.expected === "string" && r.expected.trim().length > 0)
        .map((r: any, idx: number) => ({
          number: typeof r.number === "number" && Number.isFinite(r.number) ? r.number : idx + 1,
          expected: r.expected.trim(),
          userTyped: typeof r.userTyped === "string" ? r.userTyped.trim() : "",
          isMatch: Boolean(r.isMatch),
          comment:
            typeof r.comment === "string" && r.comment.trim().length > 0
              ? r.comment.trim()
              : undefined,
        }))
    : [];

  const overallScore = clamp(
    parsed?.overallScore,
    labelResults.length > 0 ? Math.round(drawingScore * 0.6 + labelsScore * 0.4) : drawingScore
  );

  return {
    overallScore,
    drawingScore,
    labelsScore,
    isCorrect: typeof parsed?.isCorrect === "boolean" ? parsed.isCorrect : overallScore >= 75,
    feedback:
      typeof parsed?.feedback === "string" && parsed.feedback.trim()
        ? parsed.feedback.trim()
        : "AI finished comparing your drawing against the reference diagram.",
    strengths: Array.isArray(parsed?.strengths)
      ? parsed.strengths.filter((s: any) => typeof s === "string" && s.trim())
      : [],
    missingOrIncorrect: Array.isArray(parsed?.missingOrIncorrect)
      ? parsed.missingOrIncorrect.filter((s: any) => typeof s === "string" && s.trim())
      : [],
    labelResults,
  };
}
