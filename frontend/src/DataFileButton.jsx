import { t } from "./i18n";
import { useId, useRef } from "react";

export default function DataFileButton({ item }) {
  const dialog = useRef(null);
  const titleId = useId();
  const noticeId = useId();

  function openFile() {
    dialog.current.close();
    window.open(item.web_url, "_blank", "noopener,noreferrer");
  }

  return (
    <>
      <button
        type="button"
        className="sharepoint-link-button"
        aria-haspopup="dialog"
        onClick={() => dialog.current.showModal()}
      >
        <span className="sharepoint-link-mark" aria-hidden="true" />
        {item.pipeline_version === "V2" ? t("Open data file") : t("Open in SharePoint")}
      </button>
      <dialog ref={dialog} className="file-privacy" aria-labelledby={titleId} aria-describedby={noticeId}>
        <h2 id={titleId}>{t("Privacy notice")}</h2>
        <div id={noticeId}>
          <p><strong>{item.file_name}</strong> {t("may contain sensitive personal data.")}</p>
          <p>{t("Only open this file if you’re authorized. Use it only for the approved purpose. Do not share the file, its link or its contents with anyone who isn’t authorized. Keep any copies in approved storage.")}</p>
          <p>{t("By continuing, you agree to follow these rules. The file will open in a new tab.")}</p>
        </div>
        <div className="file-privacy-actions">
          <button type="button" className="secondary-button" onClick={() => dialog.current.close()}>{t("Cancel")}</button>
          <button type="button" onClick={openFile}>{t("Agree and continue")}</button>
        </div>
      </dialog>
    </>
  );
}
