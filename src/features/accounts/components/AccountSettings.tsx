"use client";
import { useEffect, useState } from "react";
import { FlashNote } from "@/components/common/FlashNote.tsx";
import { ImageIcon } from "@/components/common/icons.tsx";
import { useSession } from "./session.tsx";

const LANGUAGES = ["English", "Spanish", "Portuguese", "French", "German", "Italian", "Dutch", "Russian", "Turkish", "Arabic", "Hindi", "Urdu", "Japanese", "Korean", "Chinese"];
const LANGUAGE_KEY = "fan-desk:my-language";

/** SuperCreator's Settings: My Account (picture, name, password, chat translation) and Notifications. Nothing here is shown to other people. */
export function AccountSettings() {
  const { me, call, run, setFlash, refreshMe } = useSession();
  const [tab, setTab] = useState<"account" | "notifications">("account");
  const [name, setName] = useState(me?.name ?? "");
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [show, setShow] = useState(false);
  const [language, setLanguage] = useState("English");
  useEffect(() => { setLanguage(window.localStorage.getItem(LANGUAGE_KEY) ?? "English"); }, []);
  if (!me) return null;

  return (
    <div className="settings">
      <h2>Settings</h2>
      <div className="seg" role="tablist" aria-label="Settings">
        <button type="button" role="tab" aria-selected={tab === "account"} className={tab === "account" ? "active" : ""} onClick={() => setTab("account")}>My Account</button>
        <button type="button" role="tab" aria-selected={tab === "notifications"} className={tab === "notifications" ? "active" : ""} onClick={() => setTab("notifications")}>Notifications</button>
      </div>
      <FlashNote />

      {tab === "account" ? (
        <>
          <section className="set-row">
            <div><h3>Profile image</h3><p className="muted">Your profile isn&apos;t public, only team members can view it.</p></div>
            <div className="set-controls"><span className="set-avatar" aria-hidden="true"><ImageIcon /></span><small className="muted">Uploading a picture is not built yet.</small></div>
          </section>

          <section className="set-row">
            <div><h3>Your Personal Details</h3><p className="muted">Your details aren&apos;t public, only team members can view them.</p></div>
            <form className="set-controls" onSubmit={(e) => { e.preventDefault(); void run(async () => { await call("PATCH", "/api/me", { name }); await refreshMe(); setFlash({ kind: "ok", text: "Saved." }); }); }}>
              <input aria-label="Name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
              <input aria-label="Email" value={me.email} readOnly />
              <div><button type="submit" className="primary" disabled={!name.trim() || name.trim() === (me.name ?? "")}>Update</button></div>
            </form>
          </section>

          <section className="set-row">
            <div><h3>Change Password</h3><p className="muted">Choose a strong password to keep your account secure.</p></div>
            <form className="set-controls" onSubmit={(e) => { e.preventDefault(); void run(async () => { await call("POST", "/api/auth/password", { current, password: next }); setCurrent(""); setNext(""); setFlash({ kind: "ok", text: "Password changed." }); }); }}>
              <label className="field">Current password<input type={show ? "text" : "password"} autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} /></label>
              <label className="field">New password<input type={show ? "text" : "password"} autoComplete="new-password" placeholder="At least 10 characters" value={next} onChange={(e) => setNext(e.target.value)} /></label>
              <label className="check-row"><input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} /> Show passwords</label>
              <div><button type="submit" className="primary" disabled={!current || !next}>Change</button></div>
            </form>
          </section>

          <section className="set-row">
            <div><h3>Chat Translation</h3><p className="muted">Translate fan and creator chat messages into your language. When enabled, outbound messages you send are translated into the fan&apos;s language.</p></div>
            <div className="set-controls">
              <label className="row"><span className="grow">Translate all chats</span><input type="checkbox" role="switch" disabled title="Translation is not built yet" /></label>
              <label className="field">Your language
                <select value={language} onChange={(e) => { setLanguage(e.target.value); window.localStorage.setItem(LANGUAGE_KEY, e.target.value); }}>{LANGUAGES.map((l) => <option key={l}>{l}</option>)}</select>
              </label>
              <small className="muted">Translation is not built yet; your language is only remembered in this browser.</small>
            </div>
          </section>
        </>
      ) : (
        <section className="set-row">
          <div><h3>Desktop Notifications</h3><p className="muted">Set push desktop notifications for important events.</p></div>
          <div className="set-controls"><p className="muted">Push notifications are not built yet. The bell in the Inbox lists sales, tips, new subscribers and chats a person took over.</p></div>
        </section>
      )}
    </div>
  );
}
