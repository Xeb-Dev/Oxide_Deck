import React, { useState, useEffect } from "react";
import { X } from "lucide-react";
import EmojiPicker from "../../components/EmojiPicker";
import { getFolderPathLabel } from "../../utils/folderTree";
import type { Deck, Folder, DeckType } from "../../services/db";

interface DeckModalProps {
  editingDeck: Deck | null;
  initialFolderId?: string;
  defaultDeckType?: DeckType;
  isOpen: boolean;
  folders: Folder[];
  onClose: () => void;
  onSave: (
    name: string,
    icon: string,
    description: string,
    folderId: string | null,
    deckType: DeckType
  ) => Promise<void>;
}

export default function DeckModal({
  editingDeck,
  initialFolderId,
  defaultDeckType = "standard",
  isOpen,
  folders,
  onClose,
  onSave,
}: DeckModalProps) {
  const [deckName, setDeckName] = useState("");
  const [deckType, setDeckType] = useState<DeckType>(defaultDeckType);
  const [deckIcon, setDeckIcon] = useState(defaultDeckType === "diagram" ? "📐" : "🎴");
  const [deckDesc, setDeckDesc] = useState("");
  const [deckFolderId, setDeckFolderId] = useState<string>("none");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (editingDeck) {
      const t: DeckType = editingDeck.deck_type === "diagram" ? "diagram" : "standard";
      setDeckName(editingDeck.name);
      setDeckType(t);
      setDeckIcon(editingDeck.icon || (t === "diagram" ? "📐" : "🎴"));
      setDeckDesc(editingDeck.description || "");
      setDeckFolderId(editingDeck.folder_id || "none");
    } else {
      setDeckName("");
      setDeckType(defaultDeckType);
      setDeckIcon(defaultDeckType === "diagram" ? "📐" : "🎴");
      setDeckDesc("");
      setDeckFolderId(initialFolderId || folders[0]?.id || "none");
    }
  }, [editingDeck, initialFolderId, defaultDeckType, folders, isOpen]);

  if (!isOpen) return null;

  const handleSelectDeckType = (nextType: DeckType) => {
    setDeckType(nextType);
    if (nextType === "diagram" && deckIcon === "🎴") {
      setDeckIcon("📐");
    } else if (nextType === "standard" && deckIcon === "📐") {
      setDeckIcon("🎴");
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deckName.trim() || saving) return;

    const folderIdVal = deckFolderId === "none" || !deckFolderId ? null : deckFolderId;
    try {
      setSaving(true);
      await onSave(deckName, deckIcon, deckDesc, folderIdVal, deckType);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="notion-modal-overlay">
      <div className="notion-modal">
        <div className="notion-modal-header">
          <span className="notion-modal-title">
            {editingDeck ? "Edit Deck" : defaultDeckType === "diagram" ? "Create Diagram Deck" : "Create Deck"}
          </span>
          <button className="theme-toggle-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="notion-modal-content">
            <div className="notion-input-group">
              <label>Deck Type</label>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                <button
                  type="button"
                  onClick={() => handleSelectDeckType("standard")}
                  style={{
                    padding: "10px 12px",
                    borderRadius: "8px",
                    border:
                      deckType === "standard"
                        ? "2px solid var(--accent-color)"
                        : "1px solid var(--border-color)",
                    backgroundColor:
                      deckType === "standard" ? "var(--accent-light)" : "var(--bg-secondary)",
                    color: "var(--text-primary)",
                    cursor: "pointer",
                    textAlign: "left",
                    display: "flex",
                    flexDirection: "column",
                    gap: "2px",
                  }}
                >
                  <span style={{ fontWeight: 700, fontSize: "0.86rem" }}>🎴 Standard Deck</span>
                  <span style={{ fontSize: "0.74rem", color: "var(--text-secondary)" }}>
                    Terms, definitions & flashcards
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectDeckType("diagram")}
                  style={{
                    padding: "10px 12px",
                    borderRadius: "8px",
                    border:
                      deckType === "diagram"
                        ? "2px solid var(--accent-color)"
                        : "1px solid var(--border-color)",
                    backgroundColor:
                      deckType === "diagram" ? "var(--accent-light)" : "var(--bg-secondary)",
                    color: "var(--text-primary)",
                    cursor: "pointer",
                    textAlign: "left",
                    display: "flex",
                    flexDirection: "column",
                    gap: "2px",
                  }}
                >
                  <span style={{ fontWeight: 700, fontSize: "0.86rem" }}>📐 Diagram Deck</span>
                  <span style={{ fontSize: "0.74rem", color: "var(--text-secondary)" }}>
                    Records diagrams, labels & drawings
                  </span>
                </button>
              </div>
            </div>
            <div className="notion-input-group">
              <label>Deck Name</label>
              <input
                className="notion-input"
                type="text"
                value={deckName}
                onChange={(e) => setDeckName(e.target.value)}
                placeholder="e.g. Biology Organelles"
                required
                autoFocus
              />
            </div>
            <EmojiPicker value={deckIcon} onChange={setDeckIcon} />
            <div className="notion-input-group">
              <label>Description</label>
              <textarea
                className="notion-input"
                value={deckDesc}
                onChange={(e) => setDeckDesc(e.target.value)}
                placeholder="Brief description of what cards in this deck are about..."
                rows={2}
              />
            </div>
            <div className="notion-input-group">
              <label>Folder Assignment</label>
              <select
                className="notion-input"
                value={deckFolderId}
                onChange={(e) => setDeckFolderId(e.target.value)}
              >
                <option value="none">Uncategorized (No Folder)</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {getFolderPathLabel(folders, f.id)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="notion-modal-footer">
            <button
              type="button"
              className="notion-btn secondary"
              onClick={onClose}
              disabled={saving}
            >
              Cancel
            </button>
            <button type="submit" className="notion-btn" disabled={saving}>
              {editingDeck ? "Update" : "Create"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
