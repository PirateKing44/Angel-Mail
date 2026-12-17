"use client";
import { useEffect, useState } from "react";
import { APP_NAME } from "@/lib/brand.ts";
import { handlerUrl } from "@/lib/mailto.ts";
import { Card, Row } from "./SettingsCard.tsx";

// Settings → Inbox → Email links (roadmap UI.12): make this app the one that opens mailto: links.
// The Mac app does it itself (desktop/main.mjs `mail:*`); Chrome, Edge and Firefox are given this
// server's /?mailto=%s; Safari can't, and the iPhone needs Apple's mail-client entitlement first.
type DesktopMail = { isDefault: () => Promise<boolean>; makeDefault: () => Promise<boolean> };
type Where = "mac" | "mac-old" | "iphone" | "browser" | "none";

function where(): Where {
  const desk = (window as unknown as { sterlingDesktop?: { mail?: DesktopMail } }).sterlingDesktop;
  if (desk) return desk.mail ? "mac" : "mac-old";
  if (/SterlingMailApp|AngelMailApp/.test(navigator.userAgent)) return "iphone";
  return typeof navigator.registerProtocolHandler === "function" ? "browser" : "none";
}
const desktopMail = () => (window as unknown as { sterlingDesktop: { mail: DesktopMail } }).sterlingDesktop.mail;

export function DefaultMailCard() {
  const [at, setAt] = useState<Where | null>(null);
  const [isDefault, setIsDefault] = useState<boolean | null>(null);
  const [note, setNote] = useState("");

  useEffect(() => {
    const w = where();
    setAt(w);
    if (w === "mac") desktopMail().isDefault().then(setIsDefault, () => setIsDefault(false));
  }, []);

  const makeDefault = async () => {
    setNote("");
    try {
      await desktopMail().makeDefault();
      // macOS may take a moment (or ask first) before it reports the change.
      await new Promise((r) => setTimeout(r, 1200));
      const now = await desktopMail().isDefault();
      setIsDefault(now);
      if (!now) setNote(`macOS didn't switch. Open Mail → Settings → General → Default email reader and choose ${APP_NAME}.`);
    } catch {
      setNote(`Couldn't change it here. Open Mail → Settings → General → Default email reader and choose ${APP_NAME}.`);
    }
  };

  const useBrowser = () => {
    try {
      navigator.registerProtocolHandler("mailto", handlerUrl(location.origin));
      setNote("Your browser asks you to allow it: look for the prompt or the icon at the right of the address bar.");
    } catch {
      setNote("This browser refused. Email links can still open in the Mac app.");
    }
  };

  if (!at) return null;
  return (
    <Card title="Email links">
      {at === "mac" && (
        <Row
          title="Default email app"
          note={
            note ||
            (isDefault
              ? `Clicking an email address on a website or in another app opens a new email in ${APP_NAME}.`
              : `Email addresses you click on websites and in other apps open in another app. Make ${APP_NAME} the one that opens them.`)
          }
        >
          {isDefault ? (
            <span className="muted">{APP_NAME} is your default</span>
          ) : (
            <button className="btn" onClick={makeDefault} disabled={isDefault === null}>
              Make default
            </button>
          )}
        </Row>
      )}
      {at === "mac-old" && <Row title="Default email app" note={`Update the ${APP_NAME} Mac app, then make it your default email app here.`} />}
      {at === "iphone" && (
        <Row
          title="Default email app"
          note={`On your iPhone: Settings → Apps → Default Apps → Email. ${APP_NAME} is listed there once Apple has approved it as an email app.`}
        />
      )}
      {at === "browser" && (
        <Row title="Open email links here" note={note || `Email addresses you click in this browser open a new email in ${APP_NAME}, in a new tab. The Mac app can be your default for the whole Mac.`}>
          <button className="btn" onClick={useBrowser}>
            Use {APP_NAME}
          </button>
        </Row>
      )}
      {at === "none" && <Row title="Default email app" note={`This browser can't hand email links to a website. The ${APP_NAME} Mac app can be your default email app.`} />}
    </Card>
  );
}
