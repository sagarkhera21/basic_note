// src/Home.jsx
import React, { useEffect, useState, useMemo } from "react";
import { signOut } from "firebase/auth";
import {
  collection,
  query,
  orderBy,
  onSnapshot,
  addDoc,
  doc,
  deleteDoc,
  updateDoc,
} from "firebase/firestore";
import { auth, db } from "./firebase";

import DashboardBanner from "./DashboardBanner";      // greeting + quote banner
import NoteCalendar from "./NoteCalendar";            // NEW calendar component

export default function Home({ user }) {
  const uid = user?.uid;
  const [notes, setNotes] = useState([]);
  const [folders, setFolders] = useState(["All Notes", "Trash"]);
  const [activeFolder, setActiveFolder] = useState("All Notes");
  const [selectedNote, setSelectedNote] = useState(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [searchQ, setSearchQ] = useState("");
  const [loading, setLoading] = useState(true);

  // only for opening locked notes
  const [unlockModal, setUnlockModal] = useState({
    show: false,
    noteId: null,
    error: "",
  });

  useEffect(() => {
    if (!uid) return;
    setLoading(true);
    const colRef = collection(db, "users", uid, "notes");
    const q = query(colRef, orderBy("updatedAt", "desc"));

    const unsub = onSnapshot(
      q,
      (snap) => {
        const arr = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        setNotes(arr);

        // build folder list
        const folderSet = new Set(["All Notes", "Trash"]);
        arr.forEach((n) => {
          if (n.folder && !n.deleted) folderSet.add(n.folder);
        });
        setFolders(Array.from(folderSet));
        setLoading(false);
      },
      (err) => {
        console.error("notes snapshot error", err);
        setLoading(false);
      }
    );
    return () => unsub();
  }, [uid]);

  /* ---------- Filtering & sorting ---------- */

  const filteredNotes = useMemo(() => {
    const q = searchQ.trim().toLowerCase();
    return notes.filter((n) => {
      if (activeFolder === "Trash") {
        if (!n.deleted) return false;
      } else {
        if (n.deleted) return false;
        if (activeFolder !== "All Notes" && n.folder !== activeFolder) return false;
      }

      if (!q) return true;
      const title = (n.title || "").toLowerCase();
      const content = (n.content || "").toLowerCase();
      return title.includes(q) || content.includes(q);
    });
  }, [notes, activeFolder, searchQ]);

  // pinned first, then newest updated
  const sortedActiveNotes = useMemo(() => {
    if (activeFolder === "Trash") return filteredNotes;
    const arr = [...filteredNotes];
    arr.sort((a, b) => {
      const pa = a.pinned ? 1 : 0;
      const pb = b.pinned ? 1 : 0;
      if (pa !== pb) return pb - pa; // pinned first
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
    return arr;
  }, [filteredNotes, activeFolder]);

  const trashUnlockedCount = useMemo(
    () => notes.filter((n) => n.deleted && !n.lockHash).length,
    [notes]
  );

  /* ---------- Helpers for passwords ---------- */

  async function sha256Hex(message) {
    const enc = new TextEncoder();
    const data = enc.encode(message);
    const hashBuffer = await crypto.subtle.digest("SHA-256", data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  async function ensurePasswordForLocked(note, actionLabel) {
    // note is already known to be locked
    const pwd = window.prompt(`This note is locked. Enter password to ${actionLabel}.`);
    if (!pwd) return false;
    try {
      const hash = await sha256Hex(pwd);
      if (hash === note.lockHash) return true;
      alert("Incorrect password.");
      return false;
    } catch (e) {
      console.error("password check error", e);
      alert("Could not verify password.");
      return false;
    }
  }

  /* ---------- CRUD operations ---------- */

  const createNote = async (folder = null) => {
    if (!uid) return;
    try {
      const colRef = collection(db, "users", uid, "notes");
      const now = Date.now();
      const newNote = {
        title: "Untitled Note",
        content: "",
        folder: folder || null,
        createdAt: now,
        updatedAt: now,
        pinned: false,
        deleted: false,
        deletedAt: null,
        lockHash: null,
      };
      const docRef = await addDoc(colRef, newNote);
      setSelectedNote({ id: docRef.id, ...newNote });
      setModalOpen(true);
    } catch (err) {
      console.error("create note error", err);
      alert("Could not create note: " + err.message);
    }
  };

  const moveToTrash = async (noteId) => {
    if (!uid || !noteId) return;
    const note = notes.find((n) => n.id === noteId);
    if (!note) return;

    if (note.lockHash) {
      const ok = await ensurePasswordForLocked(note, "move to Trash");
      if (!ok) return;
    }

    try {
      await updateDoc(doc(db, "users", uid, "notes", noteId), {
        deleted: true,
        deletedAt: Date.now(),
        updatedAt: Date.now(),
      });
      setModalOpen(false);
      setSelectedNote(null);
    } catch (err) {
      console.error("trash error", err);
      alert("Could not move to trash: " + err.message);
    }
  };

  const restoreFromTrash = async (noteId) => {
    if (!uid || !noteId) return;
    try {
      await updateDoc(doc(db, "users", uid, "notes", noteId), {
        deleted: false,
        deletedAt: null,
        updatedAt: Date.now(),
      });
    } catch (err) {
      console.error("restore err", err);
      alert("Restore failed: " + err.message);
    }
  };

  const permanentlyDelete = async (noteId) => {
    if (!uid || !noteId) return;
    const note = notes.find((n) => n.id === noteId);
    if (!note) return;

    if (note.lockHash) {
      const ok = await ensurePasswordForLocked(note, "delete this note");
      if (!ok) return;
    }

    if (!window.confirm("Permanently delete this note? This cannot be undone.")) return;

    try {
      await deleteDoc(doc(db, "users", uid, "notes", noteId));
      setModalOpen(false);
      setSelectedNote(null);
    } catch (err) {
      console.error("permanent delete err", err);
      alert("Delete failed: " + err.message);
    }
  };

  const deleteAllUnlockedInTrash = async () => {
    if (!uid) return;
    const trashUnlocked = notes.filter((n) => n.deleted && !n.lockHash);
    if (trashUnlocked.length === 0) return;

    if (
      !window.confirm(
        `Permanently delete ${trashUnlocked.length} unlocked note${
          trashUnlocked.length > 1 ? "s" : ""
        }? This cannot be undone.`
      )
    ) {
      return;
    }

    try {
      await Promise.all(
        trashUnlocked.map((n) =>
          deleteDoc(doc(db, "users", uid, "notes", n.id))
        )
      );

      if (selectedNote && trashUnlocked.some((n) => n.id === selectedNote.id)) {
        setModalOpen(false);
        setSelectedNote(null);
      }
    } catch (err) {
      console.error("bulk delete err", err);
      alert("Could not delete all: " + err.message);
    }
  };

  const togglePin = async (noteId, current) => {
    if (!uid || !noteId) return;
    try {
      await updateDoc(doc(db, "users", uid, "notes", noteId), {
        pinned: !current,
        updatedAt: Date.now(),
      });
    } catch (err) {
      console.error("pin err", err);
    }
  };

  const lockNote = async (noteId, password) => {
    if (!uid || !noteId) return;
    try {
      const hash = await sha256Hex(password);
      await updateDoc(doc(db, "users", uid, "notes", noteId), {
        lockHash: hash,
        updatedAt: Date.now(),
      });
      alert("Note locked.");
    } catch (err) {
      console.error("lock err", err);
      alert("Could not lock note: " + err.message);
    }
  };

  const saveNote = async (noteId, patch) => {
    if (!uid || !noteId) return;
    try {
      const updatedAt = Date.now();
      await updateDoc(doc(db, "users", uid, "notes", noteId), {
        ...patch,
        updatedAt,
      });
      setSelectedNote((prev) =>
        prev && prev.id === noteId ? { ...prev, ...patch, updatedAt } : prev
      );
    } catch (err) {
      console.error("save err", err);
      alert("Save failed: " + err.message);
    }
  };

  /* ---------- Opening locked notes ---------- */

  const tryUnlock = async (noteId, password) => {
    const note = notes.find((n) => n.id === noteId);
    if (!note) return false;

    if (!note.lockHash) {
      setSelectedNote(note);
      setModalOpen(true);
      return true;
    }

    try {
      const hash = await sha256Hex(password);
      if (hash === note.lockHash) {
        const unlockedNote = { ...note, unlocked: true };
        setSelectedNote(unlockedNote);
        setModalOpen(true);
        return true;
      } else {
        return false;
      }
    } catch (err) {
      console.error("unlock compare err", err);
      return false;
    }
  };

  const openNote = (note) => {
    if (note.lockHash) {
      setUnlockModal({ show: true, noteId: note.id, error: "" });
    } else {
      const fresh = notes.find((n) => n.id === note.id) || note;
      setSelectedNote(fresh);
      setModalOpen(true);
    }
  };

  /* ---------- UI ---------- */

  return (
    <div className="min-h-screen bg-gray-50 text-slate-900">
      {/* Topbar */}
      <div className="flex items-center justify-between bg-white border-b border-gray-200 px-6 py-3">
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-3">
            <img
              src="/assets/logo.png"
              alt="logo"
              className="h-9 w-9 rounded-xl shadow-sm object-cover"
            />
            <div className="leading-tight">
              <div className="font-semibold text-sm">Notes</div>
              <div className="text-xs text-slate-500">Beautiful note taking</div>
            </div>
          </div>

          <button
            onClick={() => createNote()}
            className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-slate-900 text-white text-sm shadow"
            title="New note"
          >
            <span>New Note</span>
          </button>
        </div>

        <div className="flex items-center gap-3">
          {/* Calendar icon + modal */}
          <NoteCalendar notes={notes} onOpenNote={openNote} />

          <input
            value={searchQ}
            onChange={(e) => setSearchQ(e.target.value)}
            placeholder="Search notes..."
            className="w-64 bg-gray-50 border border-gray-200 px-3 py-2 rounded-lg text-sm"
          />

          <div className="flex items-center gap-3">
            <div className="h-8 w-8 rounded-full bg-gradient-to-tr from-purple-500 to-pink-400 flex items-center justify-center text-white text-sm">
              {user?.email?.[0]?.toUpperCase() || "U"}
            </div>
            <button
              onClick={() => signOut(auth)}
              className="text-sm px-3 py-1 rounded bg-red-50 text-red-600 border border-red-100"
            >
              Sign out
            </button>
          </div>
        </div>
      </div>

      {/* Greeting + quote banner */}
      <DashboardBanner />

      {/* Main layout */}
      <div className="max-w-7xl mx-auto px-6 mt-6 grid grid-cols-12 gap-6">
        {/* Sidebar */}
        <aside className="col-span-3">
          <div className="bg-white border border-gray-100 rounded-md p-4 h-[70vh] sticky top-6">
            <div className="flex items-center justify-between mb-4">
              <h4 className="font-semibold">Folders</h4>
              <button
                onClick={() => {
                  const name = window.prompt("New folder name");
                  if (!name) return;
                  setFolders((s) => Array.from(new Set([...s, name])));
                }}
                className="text-lg font-bold text-slate-400"
              >
                +
              </button>
            </div>

            <nav className="space-y-2 text-sm">
              {folders.map((f) => (
                <div
                  key={f}
                  onClick={() => setActiveFolder(f)}
                  className={`px-3 py-2 rounded-md cursor-pointer flex items-center justify-between ${
                    activeFolder === f ? "bg-blue-500 text-white" : "hover:bg-gray-50"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <svg
                      className="w-4 h-4 text-slate-400"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                    >
                      <path strokeWidth="1.5" d="M3 7h18v13H3z" />
                    </svg>
                    <span>{f}</span>
                  </div>
                  <div className="text-xs opacity-70">
                    {f === "All Notes"
                      ? notes.filter((n) => !n.deleted).length
                      : f === "Trash"
                      ? notes.filter((n) => n.deleted).length
                      : notes.filter((n) => n.folder === f && !n.deleted).length}
                  </div>
                </div>
              ))}
            </nav>
          </div>
        </aside>

        {/* Notes area */}
        <main className="col-span-9">
          <div className="bg-white border border-gray-100 rounded-md p-6 min-h-[70vh]">
            <div className="flex items-center justify-between mb-6">
              <div>
                <h2 className="text-xl font-semibold">{activeFolder}</h2>
                <div className="text-sm text-slate-500">
                  {filteredNotes.length} note{filteredNotes.length !== 1 ? "s" : ""}
                </div>
              </div>

              <div className="flex items-center gap-3">
                {activeFolder === "Trash" && trashUnlockedCount > 0 && (
                  <button
                    onClick={deleteAllUnlockedInTrash}
                    className="px-3 py-1 rounded-md border border-red-200 text-red-600 text-sm hover:bg-red-50"
                  >
                    Delete all unlocked
                  </button>
                )}
                <button
                  onClick={() =>
                    createNote(activeFolder === "All Notes" ? null : activeFolder)
                  }
                  className="px-3 py-1 rounded-md bg-slate-50 border text-sm"
                >
                  + New note
                </button>
              </div>
            </div>

            {loading ? (
              <div className="h-40 flex items-center justify-center">
                Loading notes...
              </div>
            ) : filteredNotes.length === 0 ? (
              <div className="h-[48vh] flex flex-col items-center justify-center text-slate-500">
                <img
                  src="/assets/empty-note.png"
                  alt="empty"
                  className="w-12 h-12 mb-4"
                  onError={(e) => (e.currentTarget.style.display = "none")}
                />
                <div>No notes in this folder</div>
              </div>
            ) : activeFolder === "Trash" ? (
              <div className="space-y-4">
                {filteredNotes.map((n) => (
                  <div
                    key={n.id}
                    className="p-4 rounded-lg border border-gray-100 bg-white flex items-start justify-between"
                  >
                    <div
                      className="flex-1 cursor-pointer"
                      onClick={() => openNote(n)}
                    >
                      <h3 className="font-semibold flex items-center gap-2">
                        <span>{n.title || "Untitled Note"}</span>
                        {n.lockHash ? (
                          <span title="Locked">🔒</span>
                        ) : (
                          <span title="Unlocked">🔓</span>
                        )}
                      </h3>

                      <div
                        className="text-sm text-slate-600 mt-2 break-words"
                        style={{
                          display: "-webkit-box",
                          WebkitLineClamp: 3,
                          WebkitBoxOrient: "vertical",
                          overflow: "hidden",
                          whiteSpace: "pre-wrap",
                          wordBreak: "break-all",
                          overflowWrap: "anywhere",
                        }}
                      >
                        {n.content ? n.content : <em>No content</em>}
                      </div>

                      <div className="text-xs text-slate-500 mt-2">
                        Deleted:{" "}
                        {n.deletedAt
                          ? new Date(n.deletedAt).toLocaleString()
                          : "—"}
                      </div>
                    </div>

                    <div className="flex flex-col gap-2 ml-4">
                      <button
                        onClick={() => restoreFromTrash(n.id)}
                        className="px-3 py-1 rounded-md bg-green-50 text-green-700 border text-sm"
                      >
                        Restore
                      </button>
                      <button
                        onClick={() => permanentlyDelete(n.id)}
                        className="px-3 py-1 rounded-md bg-red-50 text-red-700 border text-sm"
                      >
                        Delete forever
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
                {sortedActiveNotes.map((n) => (
                  <div
                    key={n.id}
                    className="p-4 rounded-lg border border-gray-100 bg-amber-50 cursor-pointer hover:shadow"
                    onClick={() => openNote(n)}
                  >
                    <div className="flex items-start justify-between">
                      <h3 className="font-semibold flex items-center gap-2">
                        <span>{n.title || "Untitled Note"}</span>
                        {n.lockHash && <span title="Locked">🔒</span>}
                      </h3>
                      <div
                        className="flex gap-2"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          onClick={() => togglePin(n.id, !!n.pinned)}
                          title={n.pinned ? "Unpin" : "Pin"}
                          className={`p-1 rounded ${
                            n.pinned ? "bg-yellow-300" : "hover:bg-gray-100"
                          }`}
                        >
                          📌
                        </button>

                        <button
                          onClick={() =>
                            n.lockHash
                              ? window.alert(
                                  "This note is locked. Use the card to open/unlock it."
                                )
                              : lockNote(
                                  n.id,
                                  window.prompt("Enter password to lock this note:") ||
                                    ""
                                )
                          }
                          title={n.lockHash ? "Locked" : "Lock"}
                          className="p-1 rounded hover:bg-gray-100"
                        >
                          {n.lockHash ? "🔒" : "🔓"}
                        </button>

                        <button
                          onClick={() => moveToTrash(n.id)}
                          title="Delete"
                          className="p-1 rounded hover:bg-gray-100"
                        >
                          🗑
                        </button>
                      </div>
                    </div>

                    <div
                      className="mt-3 text-sm text-slate-700 min-h-[60px] break-words"
                      style={{
                        display: "-webkit-box",
                        WebkitLineClamp: 3,
                        WebkitBoxOrient: "vertical",
                        overflow: "hidden",
                        whiteSpace: "pre-wrap",
                      }}
                    >
                      {n.lockHash ? (
                        <em className="text-slate-400">Locked note</em>
                      ) : n.content ? (
                        <div
                          style={{
                            wordBreak: "break-all",
                            overflowWrap: "anywhere",
                          }}
                        >
                          {n.content}
                        </div>
                      ) : (
                        <span className="text-slate-400">No content</span>
                      )}
                    </div>

                    <div className="mt-4 flex items-center justify-between text-xs text-slate-600">
                      <div className="px-2 py-1 rounded-full bg-white/60 text-xs">
                        you
                      </div>
                      <div>
                        {n.updatedAt
                          ? new Date(n.updatedAt).toLocaleTimeString([], {
                              hour: "numeric",
                              minute: "2-digit",
                            })
                          : ""}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </main>
      </div>

      {/* Unlock modal (only for opening locked notes) */}
      {unlockModal.show && (
        <UnlockModal
          onClose={() =>
            setUnlockModal({ show: false, noteId: null, error: "" })
          }
          onSubmit={async (pwd) => {
            const ok = await tryUnlock(unlockModal.noteId, pwd);
            if (ok) {
              setUnlockModal({ show: false, noteId: null, error: "" });
            } else {
              setUnlockModal((s) => ({ ...s, error: "Incorrect password" }));
            }
          }}
          error={unlockModal.error}
        />
      )}

      {/* Note modal */}
      {modalOpen && selectedNote && (
        <NoteModal
          note={selectedNote}
          isTrash={activeFolder === "Trash"}
          onClose={() => {
            setModalOpen(false);
            setSelectedNote(null);
          }}
          onTrash={() => moveToTrash(selectedNote.id)}
          onRestore={() => restoreFromTrash(selectedNote.id)}
          onSave={(noteId, patch) => saveNote(noteId, patch)}
          onDelete={() => permanentlyDelete(selectedNote.id)}
          onPin={() => togglePin(selectedNote.id, !!selectedNote.pinned)}
          onLock={(password) => lockNote(selectedNote.id, password)}
        />
      )}
    </div>
  );
}

/* ---------- NoteModal ---------- */

function NoteModal({
  note,
  isTrash,
  onClose,
  onTrash,
  onRestore,
  onSave,
  onDelete,
  onPin,
  onLock,
}) {
  const [editing, setEditing] = useState(!note.lockHash);
  const [title, setTitle] = useState(note.title || "");
  const [content, setContent] = useState(note.content || "");
  const [lockPwd, setLockPwd] = useState("");

  useEffect(() => {
    setTitle(note.title || "");
    setContent(note.content || "");
    if (note.unlocked) {
      setEditing(true);
    } else {
      setEditing(!note.lockHash);
    }
  }, [note]);

  const save = async () => {
    await onSave(note.id, { title, content });
    setEditing(false);
  };

  const handleLock = async () => {
    if (!lockPwd) {
      alert("Enter a password");
      return;
    }
    await onLock(lockPwd);
    setLockPwd("");
  };

 return (
  <div className="fixed inset-0 z-50 flex items-start md:items-center justify-center">
    <div
      className="absolute inset-0 bg-black/40 backdrop-blur-sm"
      onClick={onClose}
    />

      <div className="relative w-[min(980px,96%)] bg-white rounded-2xl shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 flex items-center justify-between border-b">
          <div /> {/* keeps right controls aligned */}

          <div className="flex items-center gap-3">
            <button
              onClick={(e) => {
                e.stopPropagation();
                onPin();
              }}
              title="Pin/unpin"
              className="p-2 rounded-md hover:bg-gray-50"
            >
              📌
            </button>

            {!isTrash && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  if (window.confirm("Move this note to Trash?")) onTrash();
                }}
                title="Delete"
                className="p-2 rounded-md text-red-600 hover:bg-red-50"
              >
                🗑
              </button>
            )}

            {isTrash && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  if (window.confirm("Permanently delete this note?")) onDelete();
                }}
                title="Delete forever"
                className="p-2 rounded-md text-red-600 hover:bg-red-50"
              >
                🗑🗑
              </button>
            )}

            <button
              onClick={onClose}
              className="text-slate-500 px-3 py-1 rounded hover:bg-gray-50"
            >
              ✕
            </button>
          </div>
        </div>

        <div className="p-6 space-y-6">
          <input
            className="w-full text-lg md:text-xl rounded-lg px-4 py-3 border bg-gray-50"
            placeholder="Untitled Note"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            disabled={!editing && !!note.lockHash && !isTrash}
          />

          <div className="flex items-center justify-between">
            {!isTrash && (
              <>
                {note.lockHash ? (
                  <div className="text-sm px-3 py-2 rounded bg-slate-50">
                    🔒 Locked
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <input
                      type="password"
                      placeholder="Lock password"
                      value={lockPwd}
                      onChange={(e) => setLockPwd(e.target.value)}
                      className="px-3 py-2 border rounded-md text-sm"
                    />
                    <button
                      onClick={handleLock}
                      className="px-3 py-2 rounded-md bg-yellow-400 text-sm"
                    >
                      Lock
                    </button>
                  </div>
                )}
              </>
            )}
          </div>

          <div>
            {note.lockHash && !note.unlocked && !isTrash ? (
              <div className="rounded-md border border-dashed border-slate-200 p-8 text-center text-slate-500">
                This note is locked. Unlock to view or edit.
              </div>
            ) : (
              <div className="relative">
                <textarea
                  placeholder="Start writing..."
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  className="w-full min-h-[340px] rounded-lg border px-4 py-6 text-slate-800 bg-gray-50 resize-none"
                />
                <div className="absolute bottom-6 right-6">
                  <div className="px-3 py-1 rounded-md bg-gray-800 text-white text-xs shadow">
                    Preview
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="px-6 py-4 border-t flex items-center justify-end gap-3">
          {!note.lockHash && !isTrash && !editing && (
            <button
              onClick={() => setEditing(true)}
              className="px-4 py-2 rounded-md bg-white border"
            >
              Edit
            </button>
          )}

          {editing && (
            <>
              <button
                onClick={() => {
                  setEditing(false);
                  setTitle(note.title || "");
                  setContent(note.content || "");
                }}
                className="px-4 py-2 rounded-md border"
              >
                Cancel
              </button>
              <button
                onClick={save}
                className="px-4 py-2 rounded-md bg-slate-900 text-white"
              >
                Save
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------- UnlockModal (for opening locked notes) ---------- */

function UnlockModal({ onClose, onSubmit, error }) {
  const [pwd, setPwd] = useState("");
  return (
  <div className="fixed inset-0 z-50 flex items-center justify-center">
    <div
      className="absolute inset-0 bg-black/40 backdrop-blur-sm"
      onClick={onClose}
    />

      <div className="relative w-[420px] bg-white rounded-lg p-6 shadow-lg">
        <h3 className="font-semibold mb-2">Enter password to unlock</h3>
        <input
          type="password"
          value={pwd}
          onChange={(e) => setPwd(e.target.value)}
          className="w-full border px-3 py-2 rounded-md mb-3"
        />
        {error && <div className="text-sm text-red-600 mb-2">{error}</div>}
        <div className="flex justify-end gap-3">
          <button onClick={onClose} className="px-3 py-2 rounded-md border">
            Cancel
          </button>
          <button
            onClick={() => {
              onSubmit(pwd);
              setPwd("");
            }}
            className="px-3 py-2 rounded-md bg-blue-600 text-white"
          >
            Unlock
          </button>
        </div>
      </div>
    </div>
  );
}
