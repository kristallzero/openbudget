import { useCallback, useContext, useEffect, useRef } from "react";
import { Dialog, Modal, ModalOverlay } from "react-aria-components";
import { UNSAFE_DataRouterContext, useBeforeUnload, useBlocker } from "react-router-dom";
import { Button } from "./ui";

function RouterGuard({ when, pending, language }: { when: boolean; pending: boolean; language: "en" | "ru" }) {
  const blocker = useBlocker(({ currentLocation, nextLocation }) => when && (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search));
  const reloadConfirmed = useRef(false);
  useEffect(() => {
    const acceptReload = () => {
      reloadConfirmed.current = true;
      window.setTimeout(() => { reloadConfirmed.current = false; }, 0);
    };
    window.addEventListener("openbudget:reload-confirmed", acceptReload);
    return () => window.removeEventListener("openbudget:reload-confirmed", acceptReload);
  }, []);
  useBeforeUnload(useCallback((event: BeforeUnloadEvent) => {
    if (when && !reloadConfirmed.current) {
      event.preventDefault();
      event.returnValue = "";
    }
  }, [when]));
  if (blocker.state !== "blocked") return null;
  return <ModalOverlay isOpen isDismissable={false} className="ob-modal-backdrop"><Modal className="ob-modal"><Dialog role="alertdialog" aria-labelledby="navigation-discard-title" className="ob-card ob-settings-card"><h2 id="navigation-discard-title">{language === "ru" ? "Отменить несохранённые изменения?" : "Discard unsaved changes?"}</h2><p>{language === "ru" ? "Черновик будет потерян." : "Your draft will be lost."}</p><Button isDisabled={pending} onPress={() => blocker.proceed()}>{language === "ru" ? "Отменить изменения" : "Discard"}</Button><Button onPress={() => blocker.reset()}>{language === "ru" ? "Продолжить редактирование" : "Keep editing"}</Button></Dialog></Modal></ModalOverlay>;
}
export function DraftGuard({ dirty, pending, language, allowTypeSwitch = false }: { dirty: boolean; pending: boolean; language: "en" | "ru"; allowTypeSwitch?: boolean }) {
  const router = useContext(UNSAFE_DataRouterContext);
  useEffect(() => { window.dispatchEvent(new CustomEvent("openbudget:draft", { detail: { dirty: dirty || pending, allowTypeSwitch } })); return () => { window.dispatchEvent(new CustomEvent("openbudget:draft", { detail: { dirty: false } })); }; }, [dirty, pending, allowTypeSwitch]);
  return router ? <RouterGuard when={dirty || pending} pending={pending} language={language} /> : null;
}
export function DiscardDialog({ language, pending, onDiscard, onKeep }: { language: "en" | "ru"; pending: boolean; onDiscard: () => void; onKeep: () => void }) {
  return <ModalOverlay isOpen isDismissable={false} className="ob-modal-backdrop"><Modal className="ob-modal"><Dialog role="alertdialog" aria-label={language === "ru" ? "Отменить несохранённые изменения?" : "Discard unsaved changes?"} className="ob-card ob-settings-card"><h2>{language === "ru" ? "Отменить несохранённые изменения?" : "Discard unsaved changes?"}</h2><p>{language === "ru" ? "Черновик будет потерян." : "Your draft will be lost."}</p><Button isDisabled={pending} onPress={onDiscard}>{language === "ru" ? "Отменить изменения" : "Discard"}</Button><Button onPress={onKeep}>{language === "ru" ? "Продолжить редактирование" : "Keep editing"}</Button></Dialog></Modal></ModalOverlay>;
}
