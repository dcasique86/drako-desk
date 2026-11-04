import { Icon } from "@/components/Icon";
import { Button, Badge } from "@/components/ui";
import type { ViewId } from "@/app/navigation";

const ROADMAP = [
  { title: "Interfaz del módulo y estados de conexión", done: true },
  { title: "Almacén de credenciales del sistema (infraestructura)", done: true },
  { title: "Conexión IMAP/SMTP con validación de cuenta", done: false },
  { title: "Sincronización de bandeja y lectura de mensajes", done: false },
  { title: "Soporte de Microsoft Graph (Outlook) con OAuth", done: false },
  { title: "Resumen de correo y redacción asistida por Drako", done: false },
];

export function MailView({ onNavigate }: { onNavigate: (view: ViewId) => void }) {
  return (
    <div className="view">
      <header className="view-header">
        <div className="view-header-main">
          <span className="view-eyebrow">Bandeja</span>
          <h1 className="view-title">Correo</h1>
          <p className="view-subtitle">El espacio está preparado. La conexión real, todavía no.</p>
        </div>
        <div className="view-actions">
          <Badge tone="warning" icon="clock">
            Fase 2
          </Badge>
        </div>
      </header>

      <div className="view-body">
        <div className="view-inner">
          <div className="module-hero">
            <div className="module-hero-glow" aria-hidden="true" />
            <div className="module-hero-icon">
              <Icon name="mail" size={26} />
            </div>
            <h2 className="module-hero-title">Todavía no hay ninguna bandeja conectada</h2>
            <p className="module-hero-text">
              Para leer y enviar correo de verdad hacen falta credenciales del servidor
              (IMAP/SMTP o Microsoft Graph con OAuth) y una capa de sincronización que aún no
              está escrita. No voy a mostrarte mensajes inventados: cuando exista la conexión,
              aparecerán aquí.
            </p>
            <div className="module-hero-actions">
              <Button variant="secondary" icon="settings" onClick={() => onNavigate("settings")}>
                Ver ajustes de seguridad
              </Button>
              <Button variant="ghost" icon="shield" onClick={() => onNavigate("pc")}>
                Revisar permisos
              </Button>
            </div>
          </div>

          <div className="grid-2">
            <section className="card">
              <header className="card-header">
                <div className="card-heading">
                  <h2 className="card-title">Estado del módulo</h2>
                  <p className="card-description">Qué existe hoy y qué falta, sin ambigüedad.</p>
                </div>
              </header>
              <div className="card-body">
                <ul className="roadmap">
                  {ROADMAP.map((item) => (
                    <li key={item.title} className="roadmap-item" data-done={item.done}>
                      <span className="roadmap-mark">
                        <Icon name={item.done ? "check" : "clock"} size={11} strokeWidth={2.4} />
                      </span>
                      <span className="grow">{item.title}</span>
                      <span className="roadmap-state">{item.done ? "Listo" : "Pendiente"}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </section>

            <section className="card">
              <header className="card-header">
                <div className="card-heading">
                  <h2 className="card-title">Cómo se conectará</h2>
                  <p className="card-description">Decisiones técnicas ya tomadas.</p>
                </div>
              </header>
              <div className="card-body stack">
                <div className="info-row">
                  <Icon name="key" size={16} className="dim" />
                  <div>
                    <div className="info-row-title">Credenciales fuera del código</div>
                    <p className="info-row-text">
                      Las contraseñas de aplicación y los tokens vivirán en el Administrador de
                      credenciales de Windows, igual que la clave de IA.
                    </p>
                  </div>
                </div>
                <div className="info-row">
                  <Icon name="shield" size={16} className="dim" />
                  <div>
                    <div className="info-row-title">Permiso explícito por cuenta</div>
                    <p className="info-row-text">
                      El módulo de correo tendrá su propia llave de permiso. Sin ella, Drako no
                      podrá leer ni enviar nada.
                    </p>
                  </div>
                </div>
                <div className="info-row">
                  <Icon name="lock" size={16} className="dim" />
                  <div>
                    <div className="info-row-title">Sin envío automático</div>
                    <p className="info-row-text">
                      Cualquier envío exigirá una confirmación explícita con el destinatario y el
                      texto visibles antes de salir.
                    </p>
                  </div>
                </div>
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
