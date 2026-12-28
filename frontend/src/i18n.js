import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import fr from "./locales/fr.json" with { type: "json" };

export const languages = { en: "English", fr: "Français" };
const storageKey = "alp_language";

function initialLanguage() {
  try {
    const saved = localStorage.getItem(storageKey);
    if (Object.hasOwn(languages, saved)) return saved;
  } catch {
    // Storage may be disabled in private browsing.
  }
  return navigator.language?.split("-")[0] === "fr" ? "fr" : "en";
}

// English source strings double as keys, including interpolation placeholders.
const en = Object.fromEntries(Object.keys(fr).map((key) => [key, key]));
i18n.use(initReactI18next).init({
  resources: { en: { translation: en }, fr: { translation: fr } },
  lng: initialLanguage(),
  fallbackLng: "en",
  keySeparator: false,
  nsSeparator: false,
  interpolation: { escapeValue: false },
});
document.documentElement.lang = i18n.language;

export function applyLanguage(language) {
  if (!Object.hasOwn(languages, language)) return;
  document.documentElement.lang = language;
  if (language !== i18n.language) i18n.changeLanguage(language);
  try {
    localStorage.setItem(storageKey, language);
  } catch {
    // The account preference still works without local storage.
  }
}

export const t = (key, options) => i18n.t(key, options);
export const locale = () => i18n.language === "fr" ? "fr-FR" : "en-GB";
export const serverMessage = (message) => Object.hasOwn(fr, message) ? t(message) : message;
