import React, { useState, useRef } from "react";

import { invoke } from "@tauri-apps/api/core";

import {
  getDecks,
  createFlashcard,
  createDeck,
  getFolders,
  parseDiagramData,
  Deck,
  DeckType,
  Folder,
} from "../services/db";

import {
  scanTextForFlashcards,
  scanImageForFlashcards,
  scanPdfTextForFlashcards,
  smartScanPdfForFlashcards,
  definitionSearchInPdfWithAI,
  extractAllDiagramsFromPdfWithAI,
  GeneratedFlashcard,
  PdfGeneratedFlashcard,
} from "../services/llm";
import { convertToWebP } from "../utils/image";

import {
  extractStructuredTextFromPDF,
  buildPdfPromptText,
  findPdfHighlightMatches,
  buildPdfHighlightMap,
  PdfExtractionResult,
} from "../services/pdf";

import { 
  Sparkles, Globe, Camera, Plus, Play, Trash, X, Zap, Image as ImageIcon, ImagePlus, AlertTriangle, FileText, Search, SlidersHorizontal, Shapes, Edit3
} from "lucide-react";

import EmojiPicker from "../components/EmojiPicker";
import { PdfViewer, PdfSnippet } from "../components/PDFViewer";
import StatusBanner, { StatusVariant } from "../components/StatusBanner";
import DiagramCardModal from "./diagrams/DiagramCardModal";
import ReportAIContentButton from "../components/ReportAIContentButton";
import { emitToast } from "../services/notificationService";

const DRAFT_STORAGE_KEY = "oxide_deck_flashcard_creation_draft";

interface StatusState {
  message: string;
  variant: StatusVariant;
}

interface CreateFlashcardProps {
  currentNav?: {
    page: string;
    deckId?: string;
    createTab?: 'manual' | 'ai-text' | 'ai-url' | 'ai-camera' | 'ai-pdf';
  };
  onSidebarRefresh?: () => void;
  onUnsavedChange?: (hasUnsaved: boolean) => void;
}

type ReviewFlashcard = GeneratedFlashcard | PdfGeneratedFlashcard;

export default function CreateFlashcard({ currentNav, onSidebarRefresh, onUnsavedChange }: CreateFlashcardProps) {

  const [decks, setDecks] = useState<Deck[]>([]);

  const [selectedDeckId, setSelectedDeckId] = useState(currentNav?.deckId || "");

  const [targetDeckError, setTargetDeckError] = useState(false);
  const [frontError, setFrontError] = useState(false);
  const [backError, setBackError] = useState(false);

  const deckSelectRef = useRef<HTMLSelectElement>(null);
  const reviewDeckSelectRef = useRef<HTMLSelectElement>(null);
  const frontInputRef = useRef<HTMLTextAreaElement>(null);
  const backInputRef = useRef<HTMLTextAreaElement>(null);
  const deckBarRef = useRef<HTMLDivElement>(null);

  const [draftRestoredAt, setDraftRestoredAt] = useState<string | null>(null);
  const [showOnboardingDeckPrompt, setShowOnboardingDeckPrompt] = useState(false);

  const [activeTab, setActiveTab] = useState<'manual' | 'ai-text' | 'ai-url' | 'ai-camera' | 'ai-pdf'>(
    currentNav?.createTab || 'manual'
  );

  React.useEffect(() => {
    if (currentNav?.createTab) {
      setActiveTab(currentNav.createTab);
    }
  }, [currentNav?.createTab]);

  React.useEffect(() => {
    if (currentNav?.deckId && decks.some(d => d.id === currentNav.deckId)) {
      setSelectedDeckId(currentNav.deckId);
      setTargetDeckError(false);
    }
  }, [currentNav?.deckId, decks]);

  const [loading, setLoading] = useState(false);

  const [status, setStatus] = useState<StatusState | null>(null);

  const showStatus = (message: string, variant: StatusVariant = "info", autoDismissMs?: number) => {
    setStatus({ message, variant });
    if (variant === "error") {
      emitToast("Error", message, "error");
    } else if (variant === "warning") {
      emitToast("Attention", message, "warning");
    }
    if (autoDismissMs) {
      setTimeout(() => setStatus(null), autoDismissMs);
    }
  };

  const triggerTargetDeckError = () => {
    setTargetDeckError(true);
    setTimeout(() => setTargetDeckError(false), 2500);
  };



  const [manualFront, setManualFront] = useState("");
  const [manualBack, setManualBack] = useState("");
  const [manualTags, setManualTags] = useState("");
  const [frontImageUrl, setFrontImageUrl] = useState<string | null>(null);
  const [backImageUrl, setBackImageUrl] = useState<string | null>(null);
  const [isDraggingOverFront, setIsDraggingOverFront] = useState(false);
  const [isDraggingOverBack, setIsDraggingOverBack] = useState(false);

  const [aiText, setAiText] = useState("");



  // AI URL input

  const [aiUrl, setAiUrl] = useState("");



  // Camera capture states

  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);

  const [capturedImage, setCapturedImage] = useState<string | null>(null); // base64

  const videoRef = useRef<HTMLVideoElement>(null);

  const canvasRef = useRef<HTMLCanvasElement>(null);



  // Extracted Cards for review

  const [extractedCards, setExtractedCards] = useState<ReviewFlashcard[]>([]);

  const [selectedCardIndexes, setSelectedCardIndexes] = useState<Record<number, boolean>>({});

  const [pdfFileData, setPdfFileData] = useState<Uint8Array | null>(null);

  const [pdfFileName, setPdfFileName] = useState("");

  const [pdfExtraction, setPdfExtraction] = useState<PdfExtractionResult | null>(null);

  const [pdfSourceCards, setPdfSourceCards] = useState<PdfGeneratedFlashcard[]>([]);

  const [pdfHighlightMap, setPdfHighlightMap] = useState<Record<number, number[]>>({});
  const [pdfDiagramPrompt, setPdfDiagramPrompt] = useState("");
  const [pdfCustomInstructions, setPdfCustomInstructions] = useState("");
  const [pdfDefinitionSearchPrompt, setPdfDefinitionSearchPrompt] = useState("");



  // New Deck Modal States

  const [showNewDeckModal, setShowNewDeckModal] = useState(false);

  const [newDeckName, setNewDeckName] = useState("");

  const [newDeckType, setNewDeckType] = useState<DeckType>("standard");

  const [newDeckIcon, setNewDeckIcon] = useState("🎴");

  const [isExtractingPdfDiagrams, setIsExtractingPdfDiagrams] = useState(false);
  const pdfDiagramAbortRef = useRef<AbortController | null>(null);
  const [editingExtractedDiagramIdx, setEditingExtractedDiagramIdx] = useState<number | null>(null);






  const [newDeckDesc, setNewDeckDesc] = useState("");

  const [newDeckFolderId, setNewDeckFolderId] = useState("");

  const [folders, setFolders] = useState<Folder[]>([]);



  React.useEffect(() => {
    loadData();
  }, []);

  const loadData = async () => {
    try {
      const d = await getDecks();
      setDecks(d);

      let draftDeckId: string | undefined;
      try {
        const rawDraft = localStorage.getItem(DRAFT_STORAGE_KEY);
        if (rawDraft) {
          const draft = JSON.parse(rawDraft);
          if (draft && typeof draft === "object") {
            let hasRestoredContent = false;
            if (draft.manualFront) { setManualFront(draft.manualFront); hasRestoredContent = true; }
            if (draft.manualBack) { setManualBack(draft.manualBack); hasRestoredContent = true; }
            if (draft.manualTags) { setManualTags(draft.manualTags); }
            if (draft.frontImageUrl) { setFrontImageUrl(draft.frontImageUrl); hasRestoredContent = true; }
            if (draft.backImageUrl) { setBackImageUrl(draft.backImageUrl); hasRestoredContent = true; }
            if (draft.aiText) { setAiText(draft.aiText); hasRestoredContent = true; }
            if (draft.aiUrl) { setAiUrl(draft.aiUrl); hasRestoredContent = true; }
            if (draft.pdfCustomInstructions) { setPdfCustomInstructions(draft.pdfCustomInstructions); }
            if (Array.isArray(draft.extractedCards) && draft.extractedCards.length > 0) {
              setExtractedCards(draft.extractedCards);
              setSelectedCardIndexes(draft.selectedCardIndexes || buildSelectedCardMap(draft.extractedCards));
              hasRestoredContent = true;
            }
            if (draft.activeTab && !currentNav?.createTab) {
              setActiveTab(draft.activeTab);
            }
            if (draft.selectedDeckId) {
              draftDeckId = draft.selectedDeckId;
            }
            if (hasRestoredContent && draft.savedAt) {
              const timeStr = new Date(draft.savedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
              setDraftRestoredAt(timeStr);
              emitToast("Draft Restored", `Recovered unsaved cards & inputs from ${timeStr}.`, "info");
            }
          }
        }
      } catch (err) {
        console.warn("Failed to load flashcard draft:", err);
      }

      if (currentNav?.deckId && d.some(deck => deck.id === currentNav.deckId)) {
        setSelectedDeckId(currentNav.deckId);
      } else if (draftDeckId && d.some(deck => deck.id === draftDeckId)) {
        setSelectedDeckId(draftDeckId);
      } else if (d.length > 0) {
        setSelectedDeckId(d[0].id);
      } else {
        setSelectedDeckId("");
        setShowOnboardingDeckPrompt(true);
      }

      const f = await getFolders();
      setFolders(f);
      if (f.length > 0) {
        setNewDeckFolderId(f[0].id);
      } else {
        setNewDeckFolderId("none");
      }
    } catch (e) {
      console.error(e);
    }
  };

  // Synchronize draft to localStorage and notify parent of unsaved status
  React.useEffect(() => {
    const hasUnsaved = Boolean(
      manualFront.trim() ||
      manualBack.trim() ||
      frontImageUrl ||
      backImageUrl ||
      aiText.trim() ||
      aiUrl.trim() ||
      extractedCards.length > 0 ||
      capturedImage ||
      pdfFileData
    );

    if (onUnsavedChange) {
      onUnsavedChange(hasUnsaved);
    }

    if (hasUnsaved) {
      const draft = {
        manualFront,
        manualBack,
        manualTags,
        frontImageUrl,
        backImageUrl,
        aiText,
        aiUrl,
        pdfCustomInstructions,
        extractedCards,
        selectedCardIndexes,
        activeTab,
        selectedDeckId,
        savedAt: Date.now(),
      };
      try {
        localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft));
      } catch (err) {
        try {
          const minimalDraft = { ...draft, frontImageUrl: null, backImageUrl: null };
          localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(minimalDraft));
        } catch {
          // ignore
        }
      }
    } else {
      localStorage.removeItem(DRAFT_STORAGE_KEY);
    }
  }, [
    manualFront,
    manualBack,
    manualTags,
    frontImageUrl,
    backImageUrl,
    aiText,
    aiUrl,
    pdfCustomInstructions,
    extractedCards,
    selectedCardIndexes,
    activeTab,
    selectedDeckId,
    capturedImage,
    pdfFileData,
  ]);

  const handleClearDraft = () => {
    localStorage.removeItem(DRAFT_STORAGE_KEY);
    setManualFront("");
    setManualBack("");
    setManualTags("");
    setFrontImageUrl(null);
    setBackImageUrl(null);
    setAiText("");
    setAiUrl("");
    setPdfCustomInstructions("");
    setExtractedCards([]);
    setSelectedCardIndexes({});
    setCapturedImage(null);
    setDraftRestoredAt(null);
    if (onUnsavedChange) {
      onUnsavedChange(false);
    }
    showStatus("Draft discarded.", "info", 2000);
    emitToast("Draft Cleared", "Unsaved draft inputs have been cleared.", "info");
  };

  const openCreateDeckModal = (preferredType?: DeckType | React.MouseEvent) => {
    const typeVal: DeckType = preferredType === "diagram" ? "diagram" : "standard";
    setNewDeckName("");
    setNewDeckType(typeVal);
    setNewDeckIcon(typeVal === "diagram" ? "📐" : "🎴");
    setNewDeckDesc("");
    if (folders.length > 0) {
      setNewDeckFolderId(folders[0].id);
    } else {
      setNewDeckFolderId("none");
    }
    setShowNewDeckModal(true);
  };

  const closeCreateDeckModal = () => {
    setShowNewDeckModal(false);
    if (selectedDeckId === "create_new_deck_trigger") {
      setSelectedDeckId(decks.length > 0 ? decks[0].id : "");
    }
  };

  const handleCreateNewDeck = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDeckName.trim()) {
      showStatus("Please enter a deck name.", "warning");
      return;
    }

    try {
      const folderIdVal = newDeckFolderId === "none" || !newDeckFolderId ? null : newDeckFolderId;
      const created = await createDeck(
        newDeckName.trim(),
        folderIdVal,
        newDeckIcon,
        newDeckDesc.trim(),
        newDeckType
      );
      const d = await getDecks();
      setDecks(d);
      setSelectedDeckId(created.id);
      setShowNewDeckModal(false);
      setShowOnboardingDeckPrompt(false);
      setTargetDeckError(false);
      if (onSidebarRefresh) {
        onSidebarRefresh();
      }
      showStatus(`Created and selected deck "${created.name}"!`, "success", 4000);
      emitToast("Deck Created", `Deck "${created.name}" created and set as destination.`, "success");
    } catch (err) {
      console.error(err);
      showStatus("Failed to create deck: " + (err instanceof Error ? err.message : String(err)), "error");
    }
  };

  const processImageFile = async (file: File, side: 'front' | 'back') => {
    try {
      setLoading(true);
      showStatus(`Converting image to WebP format for ${side.toUpperCase()}...`, "info");
      const webpUrl = await convertToWebP(file);
      if (side === 'front') {
        setFrontImageUrl(webpUrl);
        showStatus("Image attached to FRONT face (WebP format)!", "success", 3000);
      } else {
        setBackImageUrl(webpUrl);
        showStatus("Image attached to BACK face (WebP format)!", "success", 3000);
      }
    } catch (err: any) {
      console.error(err);
      showStatus("Failed to process image into WebP format.", "error");
    } finally {
      setLoading(false);
    }
  };

  const handleDropSide = async (e: React.DragEvent, side: 'front' | 'back') => {
    e.preventDefault();
    if (side === 'front') setIsDraggingOverFront(false);
    else setIsDraggingOverBack(false);

    const files = Array.from(e.dataTransfer.files);
    const imageFile = files.find((f) => f.type.startsWith("image/"));
    if (imageFile) {
      await processImageFile(imageFile, side);
    } else {
      showStatus("Please drop an image file (PNG, JPG, WebP).", "warning", 3000);
    }
  };

  const handlePasteSide = async (e: React.ClipboardEvent, side: 'front' | 'back') => {
    const items = Array.from(e.clipboardData.items);
    const imageItem = items.find((item) => item.type.startsWith("image/"));
    if (imageItem) {
      const file = imageItem.getAsFile();
      if (file) {
        e.preventDefault();
        await processImageFile(file, side);
      }
    }
  };

  // MANUAL CREATION SUBMIT
  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualFront.trim() && !frontImageUrl) {
      setFrontError(true);
      setTimeout(() => setFrontError(false), 2500);
      frontInputRef.current?.focus();
      showStatus("Please provide text or an image for the Front side.", "warning");
      emitToast("Front Side Required", "Please write a term/question or drop an image for the front face.", "warning");
      return;
    }
    if (!manualBack.trim() && !backImageUrl) {
      setBackError(true);
      setTimeout(() => setBackError(false), 2500);
      backInputRef.current?.focus();
      showStatus("Please provide text or an image for the Back side.", "warning");
      emitToast("Back Side Required", "Please write an answer/definition or drop an image for the back face.", "warning");
      return;
    }

    if (!selectedDeckId) {
      triggerTargetDeckError();
      if (decks.length === 0) {
        openCreateDeckModal();
      } else {
        deckSelectRef.current?.focus();
        deckSelectRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
      showStatus("Please select or create a destination deck before saving flashcards.", "warning");
      emitToast("Destination Deck Required", "Please select or create a deck before saving your flashcard.", "warning");
      return;
    }

    try {
      setLoading(true);
      await createFlashcard(selectedDeckId, manualFront || "(Image)", manualBack || "(Image)", manualTags, null, frontImageUrl, backImageUrl);
      setManualFront("");
      setManualBack("");
      setManualTags("");
      setFrontImageUrl(null);
      setBackImageUrl(null);
      setFrontError(false);
      setBackError(false);
      
      const targetDeckName = decks.find(d => d.id === selectedDeckId)?.name || "target deck";
      showStatus(`Flashcard saved successfully to "${targetDeckName}"!`, "success", 3000);
      emitToast("Card Created", `Flashcard saved to "${targetDeckName}"!`, "success");
    } catch (e) {
      console.error(e);
      showStatus("Failed to save flashcard to database.", "error");
    } finally {
      setLoading(false);
    }
  };



  const buildSelectedCardMap = (cards: ReviewFlashcard[]) => {
    const next: Record<number, boolean> = {};
    cards.forEach((_, idx) => {
      next[idx] = true;
    });
    return next;
  };

  const isPdfReviewCard = (card: ReviewFlashcard): card is PdfGeneratedFlashcard => {
    return "sourceTerm" in card;
  };

  const mergePdfHighlightState = (cards: PdfGeneratedFlashcard[]) => {
    if (!pdfExtraction) {
      setPdfHighlightMap({});
      return;
    }

    const targets = cards
      .filter((card) => Boolean(card.sourceTerm))
      .map((card) => ({
        term: card.sourceTerm,
        sourcePage: card.sourcePage,
      }));

    const matches = findPdfHighlightMatches(pdfExtraction, targets);
    setPdfHighlightMap(buildPdfHighlightMap(matches));
  };

  // PDF FILE UPLOAD & TEXT EXTRACTION
  const handlePdfUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      setLoading(true);
      showStatus(`Loading PDF: ${file.name}...`, "info");

      const buffer = await file.arrayBuffer();
      const fileBytes = new Uint8Array(buffer.slice(0));
      const extracted = await extractStructuredTextFromPDF(buffer);

      setPdfFileData(fileBytes);
      setPdfFileName(file.name);
      setPdfExtraction(extracted);
      setPdfSourceCards([]);
      setPdfHighlightMap({});

      if (!extracted.hasSelectableText || !extracted.fullText.trim()) {
        showStatus(
          "This PDF has no selectable text (scanned pages). Text scan is disabled, but you can still click 'Extract All Diagrams From PDF' using Vision AI!",
          "warning",
        );
        return;
      }

      showStatus("PDF loaded successfully. Extract definitions, run Smart Scan, or extract all diagrams in the PDF.", "success", 3500);
    } catch (err: any) {
      console.error(err);
      showStatus("Failed to load PDF: " + (err.message || err), "error");
    } finally {
      setLoading(false);
      e.target.value = "";
    }
  };

  // AI TEXT PARSER

  const handleScanText = async () => {

    if (!aiText.trim()) {
      showStatus("Please paste or type study notes into the text box before scanning.", "warning");
      emitToast("Input Required", "Paste study notes or text into the box before scanning.", "warning");
      return;
    }

    try {

      setLoading(true);

      showStatus("AI is analyzing the text. Please wait...", "info");

      setExtractedCards([]);

      

      const cards = await scanTextForFlashcards(aiText);

      setExtractedCards(cards);

      

      // Auto select all

      const initialSelect: Record<number, boolean> = {};

      cards.forEach((_, idx) => {

        initialSelect[idx] = true;

      });

      setSelectedCardIndexes(initialSelect);

      showStatus(`Successfully extracted ${cards.length} cards! Review below.`, "success");
      emitToast("Extraction Complete", `Successfully extracted ${cards.length} cards! Review below.`, "success");

    } catch (e: any) {

      console.error(e);

      showStatus(e.message || "Failed to scan text. Verify your API keys in Settings.", "error");

    } finally {

      setLoading(false);

    }

  };



  const handleScanPdfDocument = async () => {
    if (!pdfExtraction) return;

    try {
      setLoading(true);
      showStatus("AI is analyzing the loaded PDF. Please wait...", "info");

      const cards = await scanPdfTextForFlashcards(
        buildPdfPromptText(pdfExtraction),
        "document",
        pdfCustomInstructions,
      );
      setPdfSourceCards(cards);
      mergePdfHighlightState(cards);
      setExtractedCards(cards);
      setSelectedCardIndexes(buildSelectedCardMap(cards));
      showStatus(`Successfully extracted ${cards.length} cards from the PDF. Review below.`, "success");
    } catch (e: any) {
      console.error(e);
      showStatus(e.message || "Failed to scan the PDF. Verify your API keys in Settings.", "error");
    } finally {
      setLoading(false);
    }
  };

  const handleSmartScanPdf = async () => {
    if (!pdfExtraction) return;

    try {
      setLoading(true);

      const cards = await smartScanPdfForFlashcards(
        buildPdfPromptText(pdfExtraction),
        (_step, message) => showStatus(message, "info"),
        pdfCustomInstructions,
      );

      if (cards.length === 0) {
        showStatus("AI could not identify any definable terms in this PDF.", "warning");
        return;
      }

      setPdfSourceCards(cards);
      mergePdfHighlightState(cards);
      setExtractedCards(cards);
      setSelectedCardIndexes(buildSelectedCardMap(cards));
      showStatus(`Smart scan complete! Extracted ${cards.length} definition cards from the PDF.`, "success");
    } catch (e: any) {
      console.error(e);
      showStatus(e.message || "Smart scan failed. Verify your API keys in Settings.", "error");
    } finally {
      setLoading(false);
    }
  };

  const handleExtractAllPdfDiagrams = async () => {
    if (!pdfFileData || !pdfExtraction || loading) return;

    const controller = new AbortController();
    pdfDiagramAbortRef.current = controller;

    try {
      setLoading(true);
      setIsExtractingPdfDiagrams(true);
      showStatus("Vision AI is scanning PDF pages to extract all diagrams and their labels...", "info");

      const diagrams = await extractAllDiagramsFromPdfWithAI(
        pdfFileData,
        pdfExtraction,
        {
          customInstructions: pdfCustomInstructions,
          signal: controller.signal,
          onProgress: (_page, _total, _found, message) => {
            showStatus(message, "info");
          },
        }
      );

      if (diagrams.length === 0) {
        showStatus(
          controller.signal.aborted
            ? "Diagram scan stopped before any diagrams were found."
            : "No diagrams or figures were found in this PDF document.",
          "warning"
        );
        return;
      }

      setPdfSourceCards(diagrams);
      mergePdfHighlightState(diagrams);
      setExtractedCards(diagrams);
      setSelectedCardIndexes(buildSelectedCardMap(diagrams));

      // Auto-select an existing Diagram Deck if currently targeting a standard deck and one exists
      const currentDeck = decks.find((d) => d.id === selectedDeckId);
      if (currentDeck?.deck_type !== "diagram") {
        const firstDiagramDeck = decks.find((d) => d.deck_type === "diagram");
        if (firstDiagramDeck) {
          setSelectedDeckId(firstDiagramDeck.id);
        }
      }

      const stoppedNote = controller.signal.aborted ? " (stopped early)" : "";
      showStatus(
        `Extracted ${diagrams.length} diagram(s) with detected labels from the PDF${stoppedNote}! Review below.`,
        "success"
      );
      emitToast(
        "Diagrams Extracted",
        `Found ${diagrams.length} diagram(s) in "${pdfFileName}".`,
        "success"
      );
    } catch (e: any) {
      console.error(e);
      showStatus(
        e.message || "Failed to extract diagrams from PDF. Ensure a Vision AI model is configured in Settings.",
        "error"
      );
    } finally {
      setIsExtractingPdfDiagrams(false);
      pdfDiagramAbortRef.current = null;
      setLoading(false);
    }
  };

  const handleStopPdfDiagramScan = () => {
    pdfDiagramAbortRef.current?.abort();
  };

  const handleScanPdfSelection = async (selectedText: string, pageNumber: number) => {
    if (!pdfExtraction) return;

    try {
      setLoading(true);
      showStatus("AI is analyzing the selected PDF text...", "info");

      const cards = await scanPdfTextForFlashcards(selectedText, "selection", pdfCustomInstructions);
      const cardsWithPage = cards.map((c) => ({ ...c, sourcePage: pageNumber }));
      const nextPdfCards = [...pdfSourceCards, ...cardsWithPage];
      setPdfSourceCards(nextPdfCards);
      mergePdfHighlightState(nextPdfCards);
      setExtractedCards((prev) => {
        const next = [...prev, ...cardsWithPage];
        setSelectedCardIndexes(buildSelectedCardMap(next));
        return next;
      });
      showStatus(`Added ${cards.length} cards from page ${pageNumber} selection.`, "success");
    } catch (e: any) {
      console.error(e);
      showStatus(e.message || "Failed to scan the selected PDF text. Verify your API keys in Settings.", "error");
    } finally {
      setLoading(false);
    }
  };

  const handleScanPdfBatch = async (snippets: PdfSnippet[]) => {
    if (!pdfExtraction || snippets.length === 0) return;

    try {
      setLoading(true);
      showStatus(`AI is analyzing ${snippets.length} selected PDF region(s)...`, "info");

      const combinedText = snippets
        .map((s, idx) => `[Selection ${idx + 1} from Page ${s.pageNumber}]:\n${s.text}`)
        .join("\n\n");

      const cards = await scanPdfTextForFlashcards(combinedText, "selection", pdfCustomInstructions);

      const cardsWithPage = cards.map((c) => {
        const matchedSnippet = snippets.find((s) =>
          s.text.toLowerCase().includes(c.sourceTerm.toLowerCase()) ||
          c.front.toLowerCase().includes(s.text.toLowerCase())
        );
        return {
          ...c,
          sourcePage: matchedSnippet ? matchedSnippet.pageNumber : snippets[0]?.pageNumber,
        };
      });

      const nextPdfCards = [...pdfSourceCards, ...cardsWithPage];
      setPdfSourceCards(nextPdfCards);
      mergePdfHighlightState(nextPdfCards);
      setExtractedCards((prev) => {
        const next = [...prev, ...cardsWithPage];
        setSelectedCardIndexes(buildSelectedCardMap(next));
        return next;
      });
      showStatus(`Added ${cards.length} cards from ${snippets.length} queued PDF selection(s).`, "success");
    } catch (e: any) {
      console.error(e);
      showStatus(e.message || "Failed to scan batch selections. Verify your API keys in Settings.", "error");
    } finally {
      setLoading(false);
    }
  };

  const handleDefinitionSearch = async () => {
    const promptToSearch = (pdfDefinitionSearchPrompt || pdfDiagramPrompt).trim();
    if (!pdfFileData || !pdfExtraction || !promptToSearch) return;

    try {
      setLoading(true);
      showStatus(`AI is searching PDF for definition & graphics for "${promptToSearch}"...`, "info");

      const card = await definitionSearchInPdfWithAI(
        pdfFileData.buffer as ArrayBuffer,
        promptToSearch,
        pdfExtraction
      );

      setPdfSourceCards((prev) => [...prev, card]);
      mergePdfHighlightState([...pdfSourceCards, card]);
      setExtractedCards((prev) => {
        const next = [...prev, card];
        setSelectedCardIndexes(buildSelectedCardMap(next));
        return next;
      });
      setPdfDefinitionSearchPrompt("");
      setPdfDiagramPrompt("");
      const visualNotice = card.back_image_url ? " with visual image/diagram attached" : "";
      showStatus(`Definition card "${card.front}" created successfully${visualNotice}! Review below.`, "success");
      emitToast("Definition Extracted", `Created flashcard "${card.front}"${visualNotice}.`, "success");
    } catch (e: any) {
      console.error(e);
      showStatus(e.message || "Failed to extract definition from PDF. Verify model config in Settings.", "error");
    } finally {
      setLoading(false);
    }
  };

  // AI URL PARSER
  const handleScanUrl = async () => {
    if (!aiUrl.trim()) {
      showStatus("Please enter a webpage URL to scan.", "warning");
      emitToast("URL Required", "Enter a valid webpage address (e.g. Wikipedia).", "warning");
      return;
    }

    try {
      setLoading(true);
      showStatus("Scraping webpage content via Tauri...", "info");
      setExtractedCards([]);

      const html: string = await invoke("fetch_url_html", { url: aiUrl });

      showStatus("Parsing text and analyzing with AI...", "info");
      const doc = new DOMParser().parseFromString(html, "text/html");

      const scripts = doc.querySelectorAll("script, style, head, header, footer, nav");
      scripts.forEach((s) => s.remove());
      const rawText = doc.body.innerText || "";
      const cleanedText = rawText.replace(/\s+/g, " ").trim().substring(0, 8000);

      if (cleanedText.length < 50) {
        throw new Error("Could not extract meaningful text from this webpage. Page might be dynamic or require login.");
      }

      const cards = await scanTextForFlashcards(cleanedText);
      setExtractedCards(cards);
      setSelectedCardIndexes(buildSelectedCardMap(cards));
      showStatus(`Extracted ${cards.length} cards from web article! Review below.`, "success");
      emitToast("Extraction Complete", `Extracted ${cards.length} cards from web article. Review below.`, "success");
    } catch (e: any) {
      console.error(e);
      showStatus(e.message || "Failed to scan URL. Verify the webpage is public and your API configuration.", "error");
    } finally {
      setLoading(false);
    }
  };



  // CAMERA & MULTIMODAL SCANNING

  const startCamera = async () => {

    try {

      setCapturedImage(null);

      const stream = await navigator.mediaDevices.getUserMedia({

        video: { facingMode: 'environment' } // Prefer rear camera on mobile

      });

      setCameraStream(stream);

      if (videoRef.current) {

        videoRef.current.srcObject = stream;

      }

    } catch (e) {

      console.error("Failed to access camera:", e);

      showStatus("Unable to access device camera. Try uploading an image file instead.", "error");

    }

  };



  const stopCamera = () => {

    if (cameraStream) {

      cameraStream.getTracks().forEach(track => track.stop());

      setCameraStream(null);

    }

  };



  const capturePhoto = () => {

    if (videoRef.current && canvasRef.current) {

      const video = videoRef.current;

      const canvas = canvasRef.current;

      const ctx = canvas.getContext('2d');



      canvas.width = video.videoWidth;

      canvas.height = video.videoHeight;

      if (ctx) {

        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

        const dataUrl = canvas.toDataURL('image/jpeg');

        setCapturedImage(dataUrl);

        stopCamera();

      }

    }

  };



  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {

    const file = e.target.files?.[0];

    if (file) {

      const reader = new FileReader();

      reader.onload = () => {

        if (typeof reader.result === 'string') {

          setCapturedImage(reader.result);

        }

      };

      reader.readAsDataURL(file);

    }

  };



  const handleScanImage = async () => {
    if (!capturedImage) {
      showStatus("Please capture a photo or choose an image file first.", "warning");
      emitToast("Image Required", "Take a picture or choose an image file to scan.", "warning");
      return;
    }

    try {
      setLoading(true);
      showStatus("Multimodal AI is analyzing the page image...", "info");
      setExtractedCards([]);

      // Split base64 meta info
      const base64Data = capturedImage.split(',')[1];
      const mimeType = capturedImage.split(',')[0].split(':')[1].split(';')[0];

      const cards = await scanImageForFlashcards(base64Data, mimeType);
      setExtractedCards(cards);

      // Auto select all
      const initialSelect: Record<number, boolean> = {};
      cards.forEach((_, idx) => {
        initialSelect[idx] = true;
      });
      setSelectedCardIndexes(initialSelect);
      showStatus(`Image scanned successfully! Extracted ${cards.length} cards.`, "success");
      emitToast("Scan Complete", `Extracted ${cards.length} cards from image. Review below.`, "success");
    } catch (e: any) {
      console.error(e);
      showStatus(e.message || "Failed to scan image. Ensure the image is clear and you have API credits/keys configured.", "error");
    } finally {

      setLoading(false);

    }

  };



  // BULK IMPORT

  const handleImportSelected = async () => {
    if (!selectedDeckId) {
      triggerTargetDeckError();
      if (decks.length === 0) {
        openCreateDeckModal();
      } else {
        reviewDeckSelectRef.current?.focus();
      }
      showStatus("Please choose or create a destination deck before saving extracted cards.", "warning");
      emitToast("Destination Deck Required", "Please choose or create a deck before saving your flashcards.", "warning");
      return;
    }

    const importList = extractedCards.filter((_, idx) => selectedCardIndexes[idx]);

    if (importList.length === 0) {
      showStatus("No cards selected. Check at least one card in the list below to save.", "warning");
      emitToast("No Cards Selected", "Please select at least one card checkbox to import.", "warning");
      return;
    }

    try {
      setLoading(true);
      showStatus(`Importing ${importList.length} cards...`, "info");

      for (const card of importList) {
        await createFlashcard(
          selectedDeckId,
          card.front,
          card.back,
          card.tags || "",
          card.image_url || card.front_image_url || null,
          card.front_image_url || null,
          card.back_image_url || null,
          card.diagram_data || null
        );
      }

      setExtractedCards([]);
      setSelectedCardIndexes({});
      setPdfSourceCards([]);
      setPdfHighlightMap({});
      setCapturedImage(null);
      setAiText("");
      setAiUrl("");
      setDraftRestoredAt(null);
      localStorage.removeItem(DRAFT_STORAGE_KEY);
      if (onUnsavedChange) {
        onUnsavedChange(false);
      }

      const targetDeckName = decks.find(d => d.id === selectedDeckId)?.name || "target deck";
      showStatus(`Successfully imported ${importList.length} flashcards to "${targetDeckName}"!`, "success", 4000);
      emitToast("Cards Saved", `Successfully imported ${importList.length} flashcards to "${targetDeckName}"!`, "success");
    } catch (e) {
      console.error(e);
      showStatus("Import failed during database insertion.", "error");
    } finally {
      setLoading(false);
    }
  };



  const toggleSelectCard = (index: number) => {

    setSelectedCardIndexes(prev => ({

      ...prev,

      [index]: !prev[index]

    }));

  };



  const handleEditExtractedCard = (index: number, field: 'front' | 'back' | 'tags', value: string) => {

    setExtractedCards(prev => {

      const next = [...prev];

      next[index] = {

        ...next[index],

        [field]: value

      };

      return next;

    });

  };



  const handleDeleteExtractedCard = (index: number) => {
    const removedCard = extractedCards[index];
    const nextCards = extractedCards.filter((_, idx) => idx !== index);
    setExtractedCards(nextCards);
    setSelectedCardIndexes(buildSelectedCardMap(nextCards));

    if (removedCard && isPdfReviewCard(removedCard)) {
      const removeIndex = pdfSourceCards.findIndex(
        (card) =>
          card.sourceTerm === removedCard.sourceTerm &&
          card.front === removedCard.front &&
          card.back === removedCard.back &&
          card.sourceMode === removedCard.sourceMode,
      );

      const nextPdfCards =
        removeIndex >= 0 ? pdfSourceCards.filter((_, idx) => idx !== removeIndex) : pdfSourceCards;
      setPdfSourceCards(nextPdfCards);
      mergePdfHighlightState(nextPdfCards);
    }

  };



  return (

    <>

      <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>

        <div className="page-emoji">✨</div>

        <h1 className="page-title">Create Flashcards</h1>

        <p className="sub-description">

          Add flashcards manually or use AI scanning to auto-generate term lists from text, webpages, images, or PDFs.

        </p>

      </div>



      {/* Draft Restored Banner */}
      {draftRestoredAt && (
        <div className="draft-restored-banner">
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <FileText size={18} color="var(--accent-color)" style={{ flexShrink: 0 }} />
            <span>
              <strong>Unsaved Draft Restored</strong> (from {draftRestoredAt}). Your flashcard content was safely recovered.
            </span>
          </div>
          <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
            <button 
              type="button" 
              className="notion-btn secondary" 
              style={{ padding: "4px 10px", fontSize: "0.8rem", color: "var(--danger-color)" }}
              onClick={handleClearDraft}
            >
              Discard Draft
            </button>
            <button 
              type="button" 
              className="theme-toggle-btn" 
              style={{ padding: "4px" }} 
              onClick={() => setDraftRestoredAt(null)}
              title="Dismiss notice"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {/* Onboarding Callout if 0 Decks exist */}
      {decks.length === 0 && (
        <div className="onboarding-deck-callout">
          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            <AlertTriangle size={20} color="var(--warning-color)" style={{ flexShrink: 0 }} />
            <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
              <span style={{ fontWeight: 700, fontSize: "0.95rem" }}>Step 1: Create a Destination Deck</span>
              <span style={{ fontSize: "0.85rem", color: "var(--text-secondary)" }}>
                You have not created any decks yet. Create your first deck so your flashcards have a place to live.
              </span>
            </div>
          </div>
          <button 
            type="button" 
            className="notion-btn" 
            onClick={openCreateDeckModal}
            style={{ display: "flex", alignItems: "center", gap: "6px", whiteSpace: "nowrap" }}
          >
            <Plus size={16} /> Create a Deck
          </button>
        </div>
      )}

      {/* Target Deck selector */}
      <div 
        ref={deckBarRef}
        style={{ 
          border: targetDeckError ? "2px solid var(--danger-color)" : "1px solid var(--border-color)", 
          borderRadius: "8px", 
          padding: "16px",
          backgroundColor: targetDeckError ? "rgba(225, 29, 72, 0.05)" : "var(--bg-secondary)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "16px",
          transition: "all 0.2s ease",
        }}
        className={targetDeckError ? "field-shake" : ""}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <span style={{ fontSize: "0.8rem", fontWeight: 700, textTransform: "uppercase", color: targetDeckError ? "var(--danger-color)" : "var(--text-muted)" }}>Target Deck</span>
            {targetDeckError && (
              <span style={{ fontSize: "0.75rem", fontWeight: 700, color: "var(--danger-color)", display: "flex", alignItems: "center", gap: "4px" }}>
                <AlertTriangle size={13} /> Required
              </span>
            )}
          </div>
          <span style={{ fontSize: "0.88rem", color: "var(--text-secondary)" }}>Where new cards will be saved</span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
          <select 
            ref={deckSelectRef}
            className={`notion-input ${targetDeckError && !selectedDeckId ? 'field-error field-shake' : ''}`} 
            style={{ minWidth: "220px", maxWidth: "300px" }}
            value={selectedDeckId}
            onChange={(e) => {
              const val = e.target.value;
              if (val === "create_new_deck_trigger") {
                openCreateDeckModal();
              } else {
                setSelectedDeckId(val);
                setTargetDeckError(false);
              }
            }}
          >
            {decks.length === 0 ? (
              <option value="" disabled>-- No Decks Available (Create one) --</option>
            ) : (
              <option value="" disabled>-- Select Destination Deck --</option>
            )}
            {decks.map(d => (
              <option key={d.id} value={d.id}>{d.icon} {d.name}</option>
            ))}
            <option value="create_new_deck_trigger" style={{ fontWeight: "bold", color: "var(--accent-color)" }}>
              + Create New Deck...
            </option>
          </select>

          <button
            type="button"
            className="notion-btn secondary"
            onClick={openCreateDeckModal}
            title="Create a new deck without leaving this page"
            style={{ display: "flex", alignItems: "center", gap: "6px", whiteSpace: "nowrap" }}
          >
            <Plus size={15} /> New Deck
          </button>
        </div>
      </div>



      {/* Tabs */}

      <div className="notion-tabs">

        <div 

          className={`notion-tab ${activeTab === 'manual' ? 'active' : ''}`}

          onClick={() => { setActiveTab('manual'); stopCamera(); }}

        >

          Manual Entry

        </div>

        <div 

          className={`notion-tab ${activeTab === 'ai-text' ? 'active' : ''}`}
          onClick={() => { setActiveTab('ai-text'); stopCamera(); }}
        >

          AI Text Scan

        </div>

        <div 
          className={`notion-tab ${activeTab === 'ai-pdf' ? 'active' : ''}`}
          onClick={() => { setActiveTab('ai-pdf'); stopCamera(); }}
        >

          AI PDF Scan

        </div>

        <div 

          className={`notion-tab ${activeTab === 'ai-url' ? 'active' : ''}`}
          onClick={() => { setActiveTab('ai-url'); stopCamera(); }}
        >

          AI Web Link Scan

        </div>

        <div 

          className={`notion-tab ${activeTab === 'ai-camera' ? 'active' : ''}`}

          onClick={() => { setActiveTab('ai-camera'); }}

        >

          Camera / Image Scan

        </div>

      </div>



      {status && (

        <StatusBanner

          message={status.message}

          variant={status.variant}

          loading={loading && status.variant === "info"}

          onDismiss={

            status.variant === "error" || status.variant === "warning"

              ? () => setStatus(null)

              : undefined

          }

        />

      )}







      {/* Tab Panels */}

      <div style={{ display: "flex", flexDirection: "column", gap: "24px" }}>

        

        {/* MANUAL TAB */}

        {activeTab === 'manual' && (
          <form onSubmit={handleManualSubmit} style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
            
            {/* Action Bar Header */}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "0.82rem", color: "var(--text-secondary)", flexWrap: "wrap", gap: "8px" }}>
              <span style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                <ImageIcon size={14} color="var(--accent-color)" /> Drag & drop or paste an image onto either text box to attach it (saved as WebP)
              </span>
            </div>

            {/* Front Text Area with Drag & Drop */}
            <div className="notion-input-group">
              <label style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span>Front (Term / Question)</span>
                <span className="desktop-drop-hint" style={{ fontSize: "0.72rem", color: "var(--text-muted)", fontWeight: "normal" }}>
                  📷 Drop / Paste Image here for Front
                </span>
                <label className="phone-add-picture-btn">
                  <ImagePlus size={13} /> Add Picture
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) processImageFile(f, 'front');
                      e.target.value = '';
                    }}
                    style={{ display: "none" }}
                  />
                </label>
              </label>
              <textarea 
                ref={frontInputRef}
                className={`notion-input ${frontError ? 'field-error field-shake' : ''}`} 
                rows={3} 
                value={manualFront}
                onChange={(e) => {
                  setManualFront(e.target.value);
                  if (frontError) setFrontError(false);
                }}
                onDragOver={(e) => { e.preventDefault(); setIsDraggingOverFront(true); }}
                onDragLeave={(e) => { e.preventDefault(); setIsDraggingOverFront(false); }}
                onDrop={(e) => handleDropSide(e, 'front')}
                onPaste={(e) => handlePasteSide(e, 'front')}
                placeholder="Write front question/term... (or drop image here to set Front image)"
                style={{
                  border: isDraggingOverFront ? "2px dashed var(--accent-color)" : undefined,
                  backgroundColor: isDraggingOverFront ? "rgba(99, 102, 241, 0.08)" : undefined,
                  transition: "all 0.15s ease",
                }}
              />
              {/* Front Image Attached Preview */}
              {frontImageUrl && (
                <div style={{ marginTop: "6px", display: "flex", alignItems: "center", gap: "10px", padding: "8px 12px", border: "1px solid var(--accent-color)", borderRadius: "6px", backgroundColor: "var(--bg-secondary)" }}>
                  <img src={frontImageUrl} alt="Front WebP" style={{ maxWidth: "80px", maxHeight: "60px", objectFit: "contain", borderRadius: "4px", border: "1px solid var(--border-color)", backgroundColor: "#fff" }} />
                  <div style={{ flex: 1, display: "flex", flexDirection: "column" }}>
                    <span style={{ fontSize: "0.78rem", fontWeight: 700, color: "var(--accent-color)" }}>📷 Front Image Attached (Replaces Front Face)</span>
                    <span style={{ fontSize: "0.72rem", color: "var(--text-muted)" }}>Renders prominently on Front side of card</span>
                  </div>
                  <button type="button" className="notion-btn secondary" style={{ padding: "3px 8px", fontSize: "0.72rem", color: "#e11d48" }} onClick={() => setFrontImageUrl(null)}>
                    Remove
                  </button>
                </div>
              )}
            </div>

            {/* Back Text Area with Drag & Drop */}
            <div className="notion-input-group">
              <label style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span>Back (Definition / Answer)</span>
                <span className="desktop-drop-hint" style={{ fontSize: "0.72rem", color: "var(--text-muted)", fontWeight: "normal" }}>
                  📷 Drop / Paste Image here for Back
                </span>
                <label className="phone-add-picture-btn">
                  <ImagePlus size={13} /> Add Picture
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) processImageFile(f, 'back');
                      e.target.value = '';
                    }}
                    style={{ display: "none" }}
                  />
                </label>
              </label>
              <textarea 
                ref={backInputRef}
                className={`notion-input ${backError ? 'field-error field-shake' : ''}`} 
                rows={4} 
                value={manualBack}
                onChange={(e) => {
                  setManualBack(e.target.value);
                  if (backError) setBackError(false);
                }}
                onDragOver={(e) => { e.preventDefault(); setIsDraggingOverBack(true); }}
                onDragLeave={(e) => { e.preventDefault(); setIsDraggingOverBack(false); }}
                onDrop={(e) => handleDropSide(e, 'back')}
                onPaste={(e) => handlePasteSide(e, 'back')}
                placeholder="Write back answer/definition... (or drop image here to set Back image)"
                style={{
                  border: isDraggingOverBack ? "2px dashed var(--accent-color)" : undefined,
                  backgroundColor: isDraggingOverBack ? "rgba(99, 102, 241, 0.08)" : undefined,
                  transition: "all 0.15s ease",
                }}
              />
              {/* Back Image Attached Preview */}
              {backImageUrl && (
                <div style={{ marginTop: "6px", display: "flex", alignItems: "center", gap: "10px", padding: "8px 12px", border: "1px solid var(--accent-color)", borderRadius: "6px", backgroundColor: "var(--bg-secondary)" }}>
                  <img src={backImageUrl} alt="Back WebP" style={{ maxWidth: "80px", maxHeight: "60px", objectFit: "contain", borderRadius: "4px", border: "1px solid var(--border-color)", backgroundColor: "#fff" }} />
                  <div style={{ flex: 1, display: "flex", flexDirection: "column" }}>
                    <span style={{ fontSize: "0.78rem", fontWeight: 700, color: "var(--accent-color)" }}>📷 Back Image Attached (Replaces Back Face)</span>
                    <span style={{ fontSize: "0.72rem", color: "var(--text-muted)" }}>Renders prominently on Back side of card</span>
                  </div>
                  <button type="button" className="notion-btn secondary" style={{ padding: "3px 8px", fontSize: "0.72rem", color: "#e11d48" }} onClick={() => setBackImageUrl(null)}>
                    Remove
                  </button>
                </div>
              )}
            </div>

            <div className="notion-input-group">
              <label>Tags (Optional, comma separated)</label>
              <input 
                className="notion-input" 
                type="text" 
                value={manualTags}
                onChange={(e) => setManualTags(e.target.value)}
                placeholder="biology, glossary, chapter1"
              />
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: "14px", flexWrap: "wrap" }}>
              <button type="submit" className="notion-btn" disabled={loading}>
                <Plus size={16} /> Save Flashcard
              </button>
              {!selectedDeckId && (
                <span style={{ fontSize: "0.84rem", color: "var(--warning-color)", display: "flex", alignItems: "center", gap: "6px" }}>
                  <AlertTriangle size={15} /> Destination deck required (choose above or{" "}
                  <button 
                    type="button" 
                    onClick={openCreateDeckModal} 
                    style={{ background: "none", border: "none", color: "var(--accent-color)", textDecoration: "underline", cursor: "pointer", padding: 0, font: "inherit", fontWeight: 600 }}
                  >
                    create a deck now
                  </button>)
                </span>
              )}
            </div>
          </form>
        )}

        {/* AI TEXT TAB */}
        {activeTab === 'ai-text' && (
          <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
            <div className="notion-input-group">
              <label>Paste Chapter Notes, Articles, or Raw Text</label>
              <textarea 
                className="notion-input" 
                rows={10} 
                value={aiText}
                onChange={(e) => setAiText(e.target.value)}
                placeholder="Paste the educational content here. The AI will scan this content, identify core terms, definitions, and categories..."
              />
            </div>

            <button 
              type="button"
              className="notion-btn" 
              onClick={handleScanText}
              disabled={loading || !aiText.trim()}
              style={{ alignSelf: "flex-start" }}
            >
              <Sparkles size={16} /> Extract definitions using AI
            </button>
          </div>
        )}



        {/* AI PDF TAB */}

        {activeTab === 'ai-pdf' && (

          <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>

            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "14px",
                padding: "16px",
                border: "1px solid var(--border-color)",
                borderRadius: "10px",
                backgroundColor: "var(--bg-secondary)",
              }}
            >
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: "12px",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                  <span style={{ fontWeight: 700 }}>Load a PDF and extract definitions</span>
                  <span style={{ fontSize: "0.82rem", color: "var(--text-secondary)" }}>
                    Whole-document scans replace the current review list. Selection scans append into it.
                  </span>
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", gap: "10px" }}>
                  <label className="notion-btn secondary" style={{ cursor: "pointer" }}>
                    <Plus size={14} /> Choose PDF
                    <input
                      type="file"
                      accept=".pdf,application/pdf"
                      onChange={handlePdfUpload}
                      style={{ display: "none" }}
                    />
                  </label>

                  <button
                    className="notion-btn"
                    type="button"
                    onClick={handleScanPdfDocument}
                    disabled={loading || !pdfExtraction || !pdfExtraction.hasSelectableText}
                  >
                    <Sparkles size={16} /> Extract Definitions From PDF
                  </button>

                  <button
                    className="notion-btn"
                    type="button"
                    onClick={handleSmartScanPdf}
                    disabled={loading || !pdfExtraction || !pdfExtraction.hasSelectableText}
                    style={{
                      background: "linear-gradient(135deg, #6366f1, #8b5cf6)",
                      color: "#fff",
                    }}
                  >
                    <Zap size={16} /> Smart Scan (2-Step AI)
                  </button>

                  <button
                    className="notion-btn"
                    type="button"
                    onClick={handleExtractAllPdfDiagrams}
                    disabled={loading || !pdfFileData || !pdfExtraction}
                    style={{
                      background: "linear-gradient(135deg, #0ea5e9, #2563eb)",
                      color: "#fff",
                    }}
                    title="Scan all pages of this PDF to locate, crop, and auto-label every diagram"
                  >
                    <Shapes size={16} /> Get All Diagrams in PDF
                  </button>

                  {isExtractingPdfDiagrams && (
                    <button
                      className="notion-btn secondary"
                      type="button"
                      onClick={handleStopPdfDiagramScan}
                      style={{ color: "var(--danger-color)", borderColor: "var(--danger-color)" }}
                    >
                      <X size={15} /> Stop Scan (Keep Found)
                    </button>
                  )}
                </div>
              </div>

              {/* Custom Instructions for Definition Extraction */}
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "6px",
                  paddingTop: "12px",
                  borderTop: "1px dashed var(--border-color)",
                }}
              >
                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "6px",
                    fontSize: "0.82rem",
                    fontWeight: 600,
                    color: "var(--text-secondary)",
                  }}
                >
                  <SlidersHorizontal size={14} color="var(--accent-color)" />
                  Custom Extraction Instructions (Optional):
                </label>
                <input
                  type="text"
                  className="notion-input"
                  value={pdfCustomInstructions}
                  onChange={(e) => setPdfCustomInstructions(e.target.value)}
                  placeholder="e.g. Focus on equations and units / Simplify definitions for beginners / Extract only chapter 2 concepts..."
                  style={{ fontSize: "0.85rem" }}
                />
              </div>
            </div>

            {/* Definition Search (Term, Concept, Question, or Diagram) */}
            {pdfFileData && (
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "10px",
                  padding: "16px",
                  border: "1px solid var(--accent-color)",
                  borderRadius: "10px",
                  backgroundColor: "var(--bg-secondary)",
                  boxShadow: "0 2px 8px rgba(99, 102, 241, 0.05)",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <Search size={18} color="var(--accent-color)" />
                  <span style={{ fontWeight: 700, fontSize: "0.95rem" }}>Definition Search</span>
                </div>
                <p style={{ margin: 0, fontSize: "0.82rem", color: "var(--text-muted)" }}>
                  Type any prompt (e.g. a term, question, concept, or diagram to find). AI locates it in the PDF and generates the concept name and definition or image.
                </p>
                <div style={{ display: "flex", gap: "10px" }}>
                  <input
                    type="text"
                    className="notion-input"
                    value={pdfDefinitionSearchPrompt || pdfDiagramPrompt}
                    onChange={(e) => {
                      setPdfDefinitionSearchPrompt(e.target.value);
                      setPdfDiagramPrompt(e.target.value);
                    }}
                    placeholder="e.g. What is Hooke's Law? / Explain momentum formula / Find the carbon cycle diagram..."
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && (pdfDefinitionSearchPrompt || pdfDiagramPrompt).trim() && !loading) {
                        e.preventDefault();
                        handleDefinitionSearch();
                      }
                    }}
                    style={{ flex: 1 }}
                  />
                  <button
                    type="button"
                    className="notion-btn"
                    onClick={handleDefinitionSearch}
                    disabled={loading || !(pdfDefinitionSearchPrompt || pdfDiagramPrompt).trim()}
                    style={{ display: "flex", alignItems: "center", gap: "6px", whiteSpace: "nowrap" }}
                  >
                    <Sparkles size={15} /> Search & Extract
                  </button>
                </div>
              </div>
            )}

            <PdfViewer
              fileData={pdfFileData}
              fileName={pdfFileName}
              pdfPages={pdfExtraction?.pages}
              highlightMap={pdfHighlightMap}
              highlightTerms={pdfSourceCards.map((card) => card.sourceTerm)}
              busy={loading}
              onExtractSelection={handleScanPdfSelection}
              onExtractBatch={handleScanPdfBatch}
            />
          </div>

        )}



        {/* AI URL TAB */}

        {activeTab === 'ai-url' && (

          <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>

            <div className="notion-input-group">

              <label>Webpage URL to Scrape</label>

              <input 

                className="notion-input" 

                type="url" 

                value={aiUrl}

                onChange={(e) => setAiUrl(e.target.value)}

                placeholder="https://wikipedia.org/wiki/Photosynthesis"

              />

            </div>

            <button 

              className="notion-btn" 

              onClick={handleScanUrl}

              disabled={loading || !aiUrl.trim()}

              style={{ alignSelf: "flex-start" }}

            >

              <Globe size={16} /> Download & scan page text

            </button>

          </div>

        )}



        {/* CAMERA / IMAGE TAB */}

        {activeTab === 'ai-camera' && (

          <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>

            

            {/* Live Camera vs. Snapshot view */}

            {!cameraStream && !capturedImage ? (

              <div 

                style={{ 

                  border: "2px dashed var(--border-color)", 

                  borderRadius: "8px", 

                  padding: "40px", 

                  textAlign: "center",

                  display: "flex",

                  flexDirection: "column",

                  alignItems: "center",

                  gap: "16px",

                  backgroundColor: "var(--bg-secondary)"

                }}

              >

                <Camera size={36} color="var(--text-muted)" />

                <div>

                  <div style={{ fontWeight: 600 }}>Capture or upload textbook pages</div>

                  <div style={{ fontSize: "0.82rem", color: "var(--text-secondary)", marginTop: "4px" }}>

                    Snap a photo using your webcam/camera or choose an image file.

                  </div>

                </div>

                <div style={{ display: "flex", gap: "10px" }}>

                  <button className="notion-btn" onClick={startCamera}>

                    <Play size={14} /> Open Camera

                  </button>

                  <label className="notion-btn secondary" style={{ cursor: "pointer" }}>

                    <Plus size={14} /> Choose Image File

                    <input 

                      type="file" 

                      accept="image/*" 

                      onChange={handleFileUpload} 

                      style={{ display: "none" }} 

                    />

                  </label>

                </div>

              </div>

            ) : cameraStream ? (

              <div className="camera-preview-container">

                <video ref={videoRef} autoPlay playsInline className="camera-video" />

                <div className="camera-controls">

                  <button className="notion-btn" onClick={capturePhoto}>Capture Photo</button>

                  <button className="notion-btn secondary" onClick={stopCamera}>Cancel</button>

                </div>

              </div>

            ) : (

              <div style={{ display: "flex", flexDirection: "column", gap: "12px", alignItems: "center" }}>

                <img 

                  src={capturedImage!} 

                  alt="Captured scan" 

                  style={{ maxWidth: "100%", maxHeight: "300px", borderRadius: "8px", border: "1px solid var(--border-strong)" }} 

                />

                <div style={{ display: "flex", gap: "8px" }}>

                  <button className="notion-btn" onClick={handleScanImage} disabled={loading}>

                    <Sparkles size={14} /> AI Scan Image

                  </button>

                  <button className="notion-btn secondary" onClick={() => setCapturedImage(null)}>

                    Discard

                  </button>

                </div>

              </div>

            )}



            <canvas ref={canvasRef} style={{ display: "none" }} />

          </div>

        )}



        {/* REVIEW EXTRACTED CARDS FOR IMPORT */}

        {extractedCards.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: "16px", border: "1px solid var(--border-color)", borderRadius: "10px", padding: "20px", backgroundColor: "var(--bg-secondary)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "12px" }}>
              <div style={{ display: "flex", flexDirection: "column" }}>
                <span style={{ fontWeight: 700, fontSize: "1.1rem" }}>Review Extracted Cards</span>
                <span style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}>
                  Make edits, select the cards you want, and save them.
                </span>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <span style={{ fontSize: "0.82rem", fontWeight: 600, color: "var(--text-secondary)" }}>Target:</span>
                  <select
                    ref={reviewDeckSelectRef}
                    className={`notion-input ${targetDeckError && !selectedDeckId ? 'field-error field-shake' : ''}`}
                    style={{ minWidth: "170px", maxWidth: "230px", padding: "6px 10px", fontSize: "0.85rem" }}
                    value={selectedDeckId}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === "create_new_deck_trigger") {
                        openCreateDeckModal();
                      } else {
                        setSelectedDeckId(val);
                        setTargetDeckError(false);
                      }
                    }}
                  >
                    {decks.length === 0 ? (
                      <option value="" disabled>-- No Decks Available --</option>
                    ) : (
                      <option value="" disabled>-- Select Target Deck --</option>
                    )}
                    {decks.map(d => (
                      <option key={d.id} value={d.id}>{d.icon} {d.name}</option>
                    ))}
                    <option value="create_new_deck_trigger" style={{ fontWeight: "bold", color: "var(--accent-color)" }}>
                      + Create New Deck...
                    </option>
                  </select>

                  <button
                    type="button"
                    className="notion-btn secondary"
                    onClick={openCreateDeckModal}
                    title="Create a new deck"
                    style={{ padding: "6px 10px", fontSize: "0.82rem", whiteSpace: "nowrap" }}
                  >
                    <Plus size={14} /> New Deck
                  </button>
                </div>

                <button 
                  className={`notion-btn ${!selectedDeckId ? 'notion-btn--warning-hint' : ''}`} 
                  onClick={handleImportSelected} 
                  disabled={loading}
                >
                  Save Selected ({Object.values(selectedCardIndexes).filter(Boolean).length})
                </button>
              </div>
            </div>

            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap", fontSize: "0.78rem", color: "var(--text-muted)" }}>
              <span>AI-generated content may contain inaccuracies — please verify before saving.</span>
              <ReportAIContentButton
                compact
                feature="Flashcard Generation"
                contentPreview={extractedCards.slice(0, 3).map((c) => `${c.front}: ${c.back}`).join(" | ")}
                onDismissContent={() => {
                  setExtractedCards([]);
                  setSelectedCardIndexes({});
                }}
              />
            </div>

            {!selectedDeckId && (
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", padding: "12px 16px", backgroundColor: "rgba(245, 158, 11, 0.12)", border: "1px solid rgba(245, 158, 11, 0.4)", borderRadius: "8px", color: "var(--text-primary)", fontSize: "0.88rem", flexWrap: "wrap" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <AlertTriangle size={18} color="var(--warning-color)" style={{ flexShrink: 0 }} />
                  <span>
                    <strong>Destination deck required:</strong> Choose a deck above or create a new one to save these {extractedCards.length} flashcard(s).
                  </span>
                </div>
                <button type="button" className="notion-btn" style={{ padding: "4px 12px", fontSize: "0.82rem", whiteSpace: "nowrap" }} onClick={openCreateDeckModal}>
                  <Plus size={14} /> Create Deck
                </button>
              </div>
            )}



            {/* Helpful Suggestion if Extracted Cards Include Diagrams and Selected Deck is Standard */}
            {extractedCards.some((c) => Boolean(c.diagram_data || c.back_image_url)) &&
              selectedDeckId &&
              decks.find((d) => d.id === selectedDeckId)?.deck_type !== "diagram" && (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "12px",
                    padding: "12px 16px",
                    backgroundColor: "rgba(35, 131, 226, 0.08)",
                    border: "1px solid var(--accent-color)",
                    borderRadius: "8px",
                    fontSize: "0.86rem",
                    flexWrap: "wrap",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <Shapes size={18} color="var(--accent-color)" style={{ flexShrink: 0 }} />
                    <span>
                      <strong>Tip for Diagrams:</strong> Save extracted diagrams to a{" "}
                      <strong>Diagram Deck</strong> so they appear in the <strong>Diagrams</strong> memorisation tab with masked labels & AI drawing checks!
                    </span>
                  </div>
                  <button
                    type="button"
                    className="notion-btn"
                    style={{ padding: "5px 12px", fontSize: "0.8rem", whiteSpace: "nowrap" }}
                    onClick={() => openCreateDeckModal("diagram")}
                  >
                    <Plus size={14} /> Create Diagram Deck
                  </button>
                </div>
              )}

            <div className="generated-cards-list">

              {extractedCards.map((card, idx) => {

                const isSelected = !!selectedCardIndexes[idx];

                return (

                  <div key={idx} className="generated-card-item" style={{ opacity: isSelected ? 1 : 0.65 }}>

                    <div style={{ display: "flex", gap: "10px", alignItems: "center" }}>

                      <input 

                        type="checkbox" 

                        checked={isSelected}

                        onChange={() => toggleSelectCard(idx)}

                        style={{ cursor: "pointer", width: "16px", height: "16px" }}

                      />

                      <span style={{ fontSize: "0.8rem", fontWeight: 700, color: "var(--text-muted)" }}>Card #{idx + 1}</span>

                      <button 

                        type="button" 

                        className="theme-toggle-btn"

                        style={{ color: "var(--danger-color)", marginLeft: "auto", padding: "2px" }}

                        onClick={() => handleDeleteExtractedCard(idx)}

                      >

                        <Trash size={12} />

                      </button>

                    </div>



                    <div className="notion-input-group">

                      <label style={{ fontSize: "0.7rem" }}>Front</label>

                      <input 

                        className="notion-input" 

                        type="text" 

                        value={card.front}

                        onChange={(e) => handleEditExtractedCard(idx, 'front', e.target.value)}

                        placeholder="Front term"

                      />

                    </div>

                    <div className="notion-input-group">

                      <label style={{ fontSize: "0.7rem" }}>Back</label>

                      <textarea 

                        className="notion-input" 

                        rows={2}

                        value={card.back}

                        onChange={(e) => handleEditExtractedCard(idx, 'back', e.target.value)}

                        placeholder="Back definition"

                      />

                    </div>

                    {/* Attached WebP Diagram Image Preview */}
                    {card.back_image_url && (
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", padding: "8px 12px", borderRadius: "6px", border: "1px solid var(--accent-color)", backgroundColor: "var(--bg-primary)", flexWrap: "wrap" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                          <img 
                            src={card.back_image_url} 
                            alt="Diagram Graphic" 
                            style={{ maxWidth: "140px", maxHeight: "90px", objectFit: "contain", borderRadius: "4px", border: "1px solid var(--border-color)", backgroundColor: "#fff" }} 
                          />
                          <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
                            <span style={{ fontSize: "0.78rem", fontWeight: 700, color: "var(--accent-color)" }}>
                              📐 Extracted Diagram Image Attached
                            </span>
                            <span style={{ fontSize: "0.73rem", color: "var(--text-secondary)" }}>
                              {parseDiagramData(card.diagram_data).labels.length > 0
                                ? `🏷️ ${parseDiagramData(card.diagram_data).labels.length} label(s) detected & masked for memorisation`
                                : "Click 'Edit Labels' to add or auto-detect masked labels"}
                            </span>
                          </div>
                        </div>

                        <button
                          type="button"
                          className="notion-btn secondary"
                          style={{ padding: "5px 10px", fontSize: "0.76rem" }}
                          onClick={() => setEditingExtractedDiagramIdx(idx)}
                        >
                          <Edit3 size={13} /> Edit Labels / Masks
                        </button>
                      </div>
                    )}

                    <div className="notion-input-group">

                      <label style={{ fontSize: "0.7rem" }}>Tags</label>

                      <input 

                        className="notion-input" 

                        type="text" 

                        value={card.tags || ""}

                        onChange={(e) => handleEditExtractedCard(idx, 'tags', e.target.value)}

                        placeholder="Tags"

                      />

                    </div>

                  </div>

                );

              })}

            </div>

          </div>

        )}



      </div>



      {/* New Deck Modal */}

      {showNewDeckModal && (

        <div className="notion-modal-overlay">

          <div className="notion-modal">

            <div className="notion-modal-header">

              <span className="notion-modal-title">Create Deck</span>

              <button className="theme-toggle-btn" onClick={closeCreateDeckModal}><X size={16} /></button>

            </div>

            <form onSubmit={handleCreateNewDeck}>

              <div className="notion-modal-content">

                <div className="notion-input-group">
                  <label>Deck Type</label>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                    <button
                      type="button"
                      onClick={() => {
                        setNewDeckType("standard");
                        if (newDeckIcon === "📐") setNewDeckIcon("🎴");
                      }}
                      style={{
                        padding: "9px 12px",
                        borderRadius: "8px",
                        border:
                          newDeckType === "standard"
                            ? "2px solid var(--accent-color)"
                            : "1px solid var(--border-color)",
                        backgroundColor:
                          newDeckType === "standard" ? "var(--accent-light)" : "var(--bg-secondary)",
                        color: "var(--text-primary)",
                        cursor: "pointer",
                        textAlign: "left",
                        fontSize: "0.84rem",
                        fontWeight: 700,
                      }}
                    >
                      🎴 Standard Deck
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setNewDeckType("diagram");
                        if (newDeckIcon === "🎴") setNewDeckIcon("📐");
                      }}
                      style={{
                        padding: "9px 12px",
                        borderRadius: "8px",
                        border:
                          newDeckType === "diagram"
                            ? "2px solid var(--accent-color)"
                            : "1px solid var(--border-color)",
                        backgroundColor:
                          newDeckType === "diagram" ? "var(--accent-light)" : "var(--bg-secondary)",
                        color: "var(--text-primary)",
                        cursor: "pointer",
                        textAlign: "left",
                        fontSize: "0.84rem",
                        fontWeight: 700,
                      }}
                    >
                      📐 Diagram Deck
                    </button>
                  </div>
                </div>

                <div className="notion-input-group">

                  <label>Deck Name</label>

                  <input 

                    className="notion-input"

                    type="text" 

                    value={newDeckName}

                    onChange={(e) => setNewDeckName(e.target.value)}

                    placeholder="e.g. Biology Organelles"

                    required

                    autoFocus

                  />

                </div>

                <EmojiPicker value={newDeckIcon} onChange={setNewDeckIcon} />

                <div className="notion-input-group">

                  <label>Description</label>

                  <textarea 

                    className="notion-input"

                    value={newDeckDesc}

                    onChange={(e) => setNewDeckDesc(e.target.value)}

                    placeholder="Brief description of what cards in this deck are about..."

                    rows={2}

                  />

                </div>

                <div className="notion-input-group">

                  <label>Folder Assignment</label>

                  <select 

                    className="notion-input"

                    value={newDeckFolderId}

                    onChange={(e) => setNewDeckFolderId(e.target.value)}

                  >

                    <option value="none">Uncategorized (No Folder)</option>

                    {folders.map(f => (

                      <option key={f.id} value={f.id}>{f.icon} {f.name}</option>

                    ))}

                  </select>

                </div>

              </div>

              <div className="notion-modal-footer">

                <button type="button" className="notion-btn secondary" onClick={closeCreateDeckModal}>Cancel</button>

                <button type="submit" className="notion-btn">Create</button>

              </div>

            </form>

          </div>

        </div>

      )}

      {/* Onboarding Deck Guardrail Modal */}
      {showOnboardingDeckPrompt && decks.length === 0 && !showNewDeckModal && (
        <div className="notion-modal-overlay">
          <div className="notion-modal" style={{ maxWidth: "460px" }}>
            <div className="notion-modal-header">
              <span className="notion-modal-title" style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                🎴 Destination Deck Required
              </span>
              <button 
                className="theme-toggle-btn" 
                onClick={() => setShowOnboardingDeckPrompt(false)}
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </div>
            <div className="notion-modal-content" style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
              <p style={{ margin: 0, fontSize: "0.92rem", color: "var(--text-primary)", lineHeight: 1.5 }}>
                You haven't created any flashcard decks yet.
              </p>
              <p style={{ margin: 0, fontSize: "0.88rem", color: "var(--text-secondary)", lineHeight: 1.5 }}>
                In Oxide Deck, every flashcard belongs to a destination deck (e.g. <i>"Biology 101"</i> or <i>"Spanish Vocab"</i>). Create your first deck now so your cards can be saved seamlessly.
              </p>
            </div>
            <div className="notion-modal-footer" style={{ display: "flex", justifyContent: "flex-end", gap: "10px" }}>
              <button 
                type="button" 
                className="notion-btn secondary" 
                onClick={() => setShowOnboardingDeckPrompt(false)}
              >
                I'll Create Later
              </button>
              <button 
                type="button" 
                className="notion-btn" 
                onClick={() => {
                  setShowOnboardingDeckPrompt(false);
                  openCreateDeckModal();
                }}
                style={{ display: "flex", alignItems: "center", gap: "6px" }}
              >
                <Plus size={15} /> Create First Deck
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal to Edit Extracted PDF Diagram Labels & Mask Boxes before Import */}
      <DiagramCardModal
        editingCard={
          editingExtractedDiagramIdx !== null ? extractedCards[editingExtractedDiagramIdx] || null : null
        }
        isOpen={editingExtractedDiagramIdx !== null}
        onClose={() => setEditingExtractedDiagramIdx(null)}
        onSave={(front, back, tags, frontImg, backImg, diagramData) => {
          if (editingExtractedDiagramIdx === null) return;
          setExtractedCards((prev) => {
            const next = [...prev];
            next[editingExtractedDiagramIdx] = {
              ...next[editingExtractedDiagramIdx],
              front,
              back,
              tags,
              front_image_url: frontImg || undefined,
              back_image_url: backImg || undefined,
              diagram_data: diagramData,
            };
            return next;
          });
          setEditingExtractedDiagramIdx(null);
        }}
        onShowBanner={(msg, variant) => showStatus(msg, variant, 3000)}
      />

    </>

  );

}

