import { t } from "../i18n";
export default function PipelineVersionSelect({ id, value, onChange, disabled }) {
  return (
    <>
      <label htmlFor={id}>{t("Pipeline")}</label>
      <select id={id} value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled}>
        <option value="V3">{t("Version 3 - Latest")}</option>
        <option value="V2">{t("Version 2")}</option>
      </select>
    </>
  );
}
