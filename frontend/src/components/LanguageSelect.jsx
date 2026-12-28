import { languages, t } from "../i18n";

export default function LanguageSelect({ value, onChange, disabled, allowDefault }) {
  return (
    <label className="language-select">
      {t("Language")}
      <select value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled}>
        {allowDefault && <option value="">{t("Browser default")}</option>}
        {Object.entries(languages).map(([code, name]) => (
          <option key={code} value={code} lang={code}>{name}</option>
        ))}
      </select>
    </label>
  );
}
