import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Icon } from "./Icon";
import { Button, IconButton } from "./ui";

/* ------------------------------------------------------------------ */
/* Toasts                                                              */
/* ------------------------------------------------------------------ */

type ToastTone = "neutral" | "success" | "danger" | "warning";

interface ToastAction {
  label: string;
  onClick: () => void;
}

interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
  action?: ToastAction;
}

interface ToastContextValue {
  push: (message: string, tone?: ToastTone, action?: ToastAction) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast requiere <OverlayProvider>");
  return ctx;
}

/* ------------------------------------------------------------------ */
/* Confirmaciones                                                      */
/* ------------------------------------------------------------------ */

interface ConfirmOptions {
  title: string;
  description: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "danger" | "primary";
}

type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<ConfirmFn | null>(null);

export function useConfirm(): ConfirmFn {
  const ctx = useContext(ConfirmContext);
  if (!ctx) throw new Error("useConfirm requiere <OverlayProvider>");
  return ctx;
}

interface PendingConfirm extends ConfirmOptions {
  id: number;
  resolve: (value: boolean) => void;
}

export function OverlayProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const toastId = useRef(0);
  const confirmId = useRef(0);

  const push = useCallback(
    (message: string, tone: ToastTone = "neutral", action?: ToastAction) => {
      const id = ++toastId.current;
      setToasts((current) => [...current, { id, message, tone, action }]);
      // Las acciones necesitan algo más de tiempo para poder pulsarlas.
      const lifetime = action ? 5000 : 3800;
      window.setTimeout(() => {
        setToasts((current) => current.filter((toast) => toast.id !== id));
      }, lifetime);
    },
    [],
  );

  const confirm = useCallback<ConfirmFn>((options) => {
    return new Promise<boolean>((resolve) => {
      setPending({ ...options, id: ++confirmId.current, resolve });
    });
  }, []);

  const settle = (value: boolean) => {
    pending?.resolve(value);
    setPending(null);
  };

  useEffect(() => {
    if (!pending) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") settle(false);
      if (event.key === "Enter") settle(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending]);

  const toastValue = useMemo(() => ({ push }), [push]);

  return (
    <ToastContext.Provider value={toastValue}>
      <ConfirmContext.Provider value={confirm}>
        {children}

        <div className="toast-stack" aria-live="polite">
          {toasts.map((toast) => (
            <div key={toast.id} className={`toast toast-${toast.tone}`}>
              <Icon
                name={toast.tone === "danger" ? "alert" : toast.tone === "success" ? "check" : "info"}
                size={15}
              />
              <span>{toast.message}</span>
              {toast.action ? (
                <button
                  type="button"
                  className="toast-action"
                  onClick={() => {
                    toast.action?.onClick();
                    setToasts((current) => current.filter((item) => item.id !== toast.id));
                  }}
                >
                  {toast.action.label}
                </button>
              ) : null}
            </div>
          ))}
        </div>

        {pending ? (
          <div className="modal-backdrop" role="presentation" onMouseDown={() => settle(false)}>
            <div
              className="modal modal-confirm"
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="confirm-title"
              onMouseDown={(event) => event.stopPropagation()}
            >
              <div className={`confirm-icon ${pending.tone === "danger" ? "is-danger" : ""}`}>
                <Icon name={pending.tone === "danger" ? "alert" : "shield"} size={20} />
              </div>
              <div className="confirm-copy">
                <h2 id="confirm-title" className="modal-title">
                  {pending.title}
                </h2>
                <div className="modal-description">{pending.description}</div>
              </div>
              <div className="modal-actions">
                <Button variant="ghost" onClick={() => settle(false)}>
                  {pending.cancelLabel ?? "Cancelar"}
                </Button>
                <Button
                  variant={pending.tone === "danger" ? "danger" : "primary"}
                  onClick={() => settle(true)}
                  autoFocus
                >
                  {pending.confirmLabel ?? "Continuar"}
                </Button>
              </div>
            </div>
          </div>
        ) : null}
      </ConfirmContext.Provider>
    </ToastContext.Provider>
  );
}

/* ------------------------------------------------------------------ */
/* Modal genérico                                                      */
/* ------------------------------------------------------------------ */

export function Modal({
  title,
  description,
  onClose,
  children,
  footer,
  width = 520,
}: {
  title: string;
  description?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        style={{ maxWidth: width }}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="modal-header">
          <div className="modal-heading">
            <h2 className="modal-title">{title}</h2>
            {description ? <p className="modal-description">{description}</p> : null}
          </div>
          <IconButton icon="x" label="Cerrar" onClick={onClose} />
        </header>
        <div className="modal-body">{children}</div>
        {footer ? <footer className="modal-footer">{footer}</footer> : null}
      </div>
    </div>
  );
}
