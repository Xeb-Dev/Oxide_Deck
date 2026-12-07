import React, { useState, useEffect, useRef } from "react";
import { X, ImagePlus, ArrowLeftRight, Plus, Pin } from "lucide-react";
import { convertToWebP } from "../../utils/image";
import FlashcardImage from "../../components/FlashcardImage";
import type { StatusVariant } from "../../components/StatusBanner";
import type { Flashcard } from "../../services/db";

interface CardModalProps {
  editingCard: Flashcard | null;
  isOpen: boolean;
  onClose: () => void;
  onSave: (
    front: string,
    back: string,
    tags: string,
    frontImg: string | null,
    backImg: string | null
  ) => Promise<void>;
  onShowBanner: (message: string, variant: StatusVariant) => void;
}

export default function CardModal({
  editingCard,
  isOpen,
  onClose,
  onSave,
  onShowBanner,
}: CardModalProps) {
  const [cardFront, setCardFront] = useState("");
  const [cardBack, setCardBack] = useState("");
  const [cardTags, setCardTags] = useState("");
  const [cardFrontImageUrl, setCardFrontImageUrl] = useState<string | null>(null);
  const [cardBackImageUrl, setCardBackImageUrl] = useState<string | null>(null);
  const [isDraggingOverFrontModal, setIsDraggingOverFrontModal] = useState(false);
  const [isDraggingOverBackModal, setIsDraggingOverBackModal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [addedInSessionCount, setAddedInSessionCount] = useState(0);
  const [keepTags, setKeepTags] = useState(true);
  const frontInputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setAddedInSessionCount(0);
    if (editingCard) {
      setCardFront(editingCard.front === "(Image)" ? "" : editingCard.front);
      setCardBack(editingCard.back === "(Image)" ? "" : editingCard.back);
      setCardTags(editingCard.tags || "");
      setCardFrontImageUrl(editingCard.front_image_url || editingCard.image_url || null);
      setCardBackImageUrl(editingCard.back_image_url || null);
    } else {
      setCardFront("");
      setCardBack("");
      setCardTags("");
      setCardFrontImageUrl(null);
      setCardBackImageUrl(null);
      if (isOpen) {
        requestAnimationFrame(() => frontInputRef.current?.focus());
      }
    }
  }, [editingCard, isOpen]);

  if (!isOpen) return null;

  const processCardModalImage = async (file: File, side: "front" | "back") => {
    try {
      onShowBanner(`Converting image to WebP format for ${side.toUpperCase()}...`, "info");
      const webpUrl = await convertToWebP(file);
      if (side === "front") {
        setCardFrontImageUrl(webpUrl);
      } else {
        setCardBackImageUrl(webpUrl);
      }
      onShowBanner(`Image attached to ${side.toUpperCase()} (WebP format)!`, "success");
    } catch (err: any) {
      console.error(err);
      onShowBanner("Failed to process image into WebP format.", "error");
    }
  };

  const handleCardModalDrop = async (e: React.DragEvent, side: "front" | "back") => {
    e.preventDefault();
    if (side === "front") setIsDraggingOverFrontModal(false);
    else setIsDraggingOverBackModal(false);

    const files = Array.from(e.dataTransfer.files);
    const imageFile = files.find((f) => f.type.startsWith("image/"));
    if (imageFile) {
      await processCardModalImage(imageFile, side);
    }
  };

  const handleCardModalPaste = async (e: React.ClipboardEvent, side: "front" | "back") => {
    const items = Array.from(e.clipboardData.items);
    const imageItem = items.find((item) => item.type.startsWith("image/"));
    if (imageItem) {
      const file = imageItem.getAsFile();
      if (file) {
        e.preventDefault();
        await processCardModalImage(file, side);
      }
    }
  };

  const handleSwapSides = () => {
    setCardFront(cardBack);
    setCardBack(cardFront);
    setCardFrontImageUrl(cardBackImageUrl);
    setCardBackImageUrl(cardFrontImageUrl);
  };

  const handleShortcutKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      e.currentTarget.form?.requestSubmit();
    }
  };

  const saveCardAction = async (closeAfterSave: boolean) => {
    if ((!cardFront.trim() && !cardFrontImageUrl) || (!cardBack.trim() && !cardBackImageUrl) || saving) {
      return;
    }

    try {
      setSaving(true);
      await onSave(
        cardFront.trim() || "(Image)",
        cardBack.trim() || "(Image)",
        cardTags.trim(),
        cardFrontImageUrl,
        cardBackImageUrl
      );

      if (closeAfterSave || editingCard) {
        onClose();
      } else {
        setAddedInSessionCount((c) => c + 1);
        setCardFront("");
        setCardBack("");
        if (!keepTags) setCardTags("");
        setCardFrontImageUrl(null);
        setCardBackImageUrl(null);
        requestAnimationFrame(() => frontInputRef.current?.focus());
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await saveCardAction(Boolean(editingCard));
  };

  return (
    <div className="notion-modal-overlay">
      <div className="notion-modal">
        <div className="notion-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <span className="notion-modal-title">
              {editingCard ? "Edit Flashcard" : "Add Flashcards"}
            </span>
            {!editingCard && addedInSessionCount > 0 && (
              <span className="deck-card-new-badge" style={{ textTransform: "none", fontSize: "0.74rem" }}>
                ✓ Added {addedInSessionCount} {addedInSessionCount === 1 ? "card" : "cards"}
              </span>
            )}
          </div>
          <button type="button" className="theme-toggle-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="notion-modal-content">
            <div className="notion-input-group">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "4px" }}>
                <label htmlFor="card-modal-front">Front (Question / Term)</label>
                <label className="composer-icon-btn" title="Attach, drop, or paste image (Ctrl+V)">
                  <ImagePlus size={13} /> Image
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) processCardModalImage(f, "front");
                      e.target.value = "";
                    }}
                    style={{ display: "none" }}
                  />
                </label>
              </div>
              <textarea
                id="card-modal-front"
                ref={frontInputRef}
                className="notion-input"
                rows={3}
                value={cardFront}
                onChange={(e) => setCardFront(e.target.value)}
                onKeyDown={handleShortcutKeyDown}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDraggingOverFrontModal(true);
                }}
                onDragLeave={(e) => {
                  e.preventDefault();
                  setIsDraggingOverFrontModal(false);
                }}
                onDrop={(e) => handleCardModalDrop(e, "front")}
                onPaste={(e) => handleCardModalPaste(e, "front")}
                placeholder="Write question or term..."
                style={{
                  border: isDraggingOverFrontModal ? "2px dashed var(--accent-color)" : undefined,
                  backgroundColor: isDraggingOverFrontModal ? "rgba(99, 102, 241, 0.08)" : undefined,
                }}
              />
              {cardFrontImageUrl && (
                <div style={{ marginTop: "6px", display: "flex", alignItems: "center", gap: "10px", padding: "6px 10px", border: "1px solid var(--accent-color)", borderRadius: "6px", backgroundColor: "var(--bg-secondary)" }}>
                  <FlashcardImage src={cardFrontImageUrl} alt="Front WebP" style={{ maxWidth: "60px", maxHeight: "45px", objectFit: "contain", borderRadius: "4px", border: "1px solid var(--border-color)", backgroundColor: "#fff" }} />
                  <span style={{ flex: 1, fontSize: "0.76rem", fontWeight: 600, color: "var(--accent-color)" }}>Front Image Attached</span>
                  <button type="button" className="notion-btn secondary" style={{ padding: "2px 6px", fontSize: "0.7rem", color: "var(--danger-color)" }} onClick={() => setCardFrontImageUrl(null)}>Remove</button>
                </div>
              )}
            </div>

            <div style={{ display: "flex", justifyContent: "center", margin: "-4px 0" }}>
              <button
                type="button"
                className="notion-btn secondary"
                style={{ padding: "4px 10px", fontSize: "0.75rem", gap: "6px" }}
                onClick={handleSwapSides}
                title="Swap Front and Back"
              >
                <ArrowLeftRight size={13} /> Swap Front ↔ Back
              </button>
            </div>

            <div className="notion-input-group">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "4px" }}>
                <label htmlFor="card-modal-back">Back (Answer / Definition)</label>
                <label className="composer-icon-btn" title="Attach, drop, or paste image (Ctrl+V)">
                  <ImagePlus size={13} /> Image
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) processCardModalImage(f, "back");
                      e.target.value = "";
                    }}
                    style={{ display: "none" }}
                  />
                </label>
              </div>
              <textarea
                id="card-modal-back"
                className="notion-input"
                rows={4}
                value={cardBack}
                onChange={(e) => setCardBack(e.target.value)}
                onKeyDown={handleShortcutKeyDown}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDraggingOverBackModal(true);
                }}
                onDragLeave={(e) => {
                  e.preventDefault();
                  setIsDraggingOverBackModal(false);
                }}
                onDrop={(e) => handleCardModalDrop(e, "back")}
                onPaste={(e) => handleCardModalPaste(e, "back")}
                placeholder="Write answer or definition..."
                style={{
                  border: isDraggingOverBackModal ? "2px dashed var(--accent-color)" : undefined,
                  backgroundColor: isDraggingOverBackModal ? "rgba(99, 102, 241, 0.08)" : undefined,
                }}
              />
              {cardBackImageUrl && (
                <div style={{ marginTop: "6px", display: "flex", alignItems: "center", gap: "10px", padding: "6px 10px", border: "1px solid var(--accent-color)", borderRadius: "6px", backgroundColor: "var(--bg-secondary)" }}>
                  <FlashcardImage src={cardBackImageUrl} alt="Back WebP" style={{ maxWidth: "60px", maxHeight: "45px", objectFit: "contain", borderRadius: "4px", border: "1px solid var(--border-color)", backgroundColor: "#fff" }} />
                  <span style={{ flex: 1, fontSize: "0.76rem", fontWeight: 600, color: "var(--accent-color)" }}>Back Image Attached</span>
                  <button type="button" className="notion-btn secondary" style={{ padding: "2px 6px", fontSize: "0.7rem", color: "var(--danger-color)" }} onClick={() => setCardBackImageUrl(null)}>Remove</button>
                </div>
              )}
            </div>

            <div className="notion-input-group">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "4px" }}>
                <label htmlFor="card-modal-tags">Tags (Comma separated)</label>
                {!editingCard && (
                  <button
                    type="button"
                    className={`composer-pin-btn ${keepTags ? "active" : ""}`}
                    aria-pressed={keepTags}
                    onClick={() => setKeepTags((k) => !k)}
                    title="Keep tags filled after saving"
                  >
                    <Pin size={11} /> Keep tags
                  </button>
                )}
              </div>
              <input
                id="card-modal-tags"
                className="notion-input"
                type="text"
                value={cardTags}
                onChange={(e) => setCardTags(e.target.value)}
                placeholder="biology, cells, organelles"
              />
            </div>
          </div>
          <div className="notion-modal-footer">
            <span style={{ fontSize: "0.74rem", color: "var(--text-muted)", marginRight: "auto" }}>
              Ctrl + Enter {editingCard ? "to save" : "for next"}
            </span>
            <button
              type="button"
              className="notion-btn secondary"
              onClick={onClose}
              disabled={saving}
            >
              Cancel
            </button>
            {!editingCard && (
              <button
                type="button"
                className="notion-btn secondary"
                onClick={() => saveCardAction(true)}
                disabled={saving}
              >
                Save & Close
              </button>
            )}
            <button type="submit" className="notion-btn" disabled={saving}>
              {editingCard ? (
                "Save Changes"
              ) : (
                <>
                  <Plus size={15} /> Add & Next
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
