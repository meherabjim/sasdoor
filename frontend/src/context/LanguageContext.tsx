"use client";

import { createContext, Fragment, useCallback, useContext, useEffect, useRef, useState, ReactNode } from "react";
import { applyContent, ContentItem, hiddenSections } from "@/lib/siteContent";
import { loadShop, shopNow } from "@/lib/shop";

type Language = "en" | "bn";

type LanguageContextType = {
  language: Language;
  setLanguage: (language: Language) => void;
  /** website content from admin (text, images, hidden sections, portfolio) */
  content: ContentItem[];
  isHidden: (sectionKey: string) => boolean;
  reloadContent: () => Promise<void>;
};

const LanguageContext = createContext<LanguageContextType | undefined>(undefined);
const API = process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:5000";

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLang] = useState<Language>("en");
  const [content, setContent] = useState<ContentItem[]>([]);
  const [version, setVersion] = useState(0);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  /** name|address the text was last laid out with; "" until the first load has landed */
  const applied = useRef("");

  const reloadContent = useCallback(async () => {
    // the company (name, address, currency) and the admin's text edits, together, then one redraw
    const [shop, items] = await Promise.all([
      loadShop(),
      fetch(`${API}/api/public/content`).then((r) => (r.ok ? r.json() : null)).then((j) => (j?.data ?? []) as ContentItem[]).catch(() => [] as ContentItem[]),
    ]);
    applyContent(items, shop);
    applied.current = `${shop.name}|${shop.address}`;
    setContent(items);
    setHidden(hiddenSections(items));
    setVersion((v) => v + 1);
  }, []);

  useEffect(() => {
    let saved: string | null = null;
    try { saved = localStorage.getItem("sas-lang"); } catch { /* ignore */ }
    if (saved === "en" || saved === "bn") setLang(saved);
    // a first-time visitor gets the language the shop chose (Settings → Company)
    else loadShop().then((s) => { if (s.language === "bn") setLang("bn"); });
    reloadContent();
  }, [reloadContent]);

  // the admin renamed the shop or changed its address: lay the text over again (only on a real change)
  useEffect(() => {
    const again = () => {
      const s = shopNow();
      if (`${s.name}|${s.address}` === applied.current) return;
      applyContent(content, s); applied.current = `${s.name}|${s.address}`; setVersion((v) => v + 1);
    };
    window.addEventListener("sas:shop", again);
    return () => window.removeEventListener("sas:shop", again);
  }, [content]);

  const setLanguage = (l: Language) => { setLang(l); try { localStorage.setItem("sas-lang", l); } catch { /* ignore */ } };

  return (
    <LanguageContext.Provider value={{ language, setLanguage, content, isHidden: (k) => hidden.has(k), reloadContent }}>
      <Fragment key={version}>{children}</Fragment>
    </LanguageContext.Provider>
  );
}

export function useLanguage() {
  const context = useContext(LanguageContext);
  if (!context) throw new Error("useLanguage must be used inside LanguageProvider");
  return context;
}
