import { Icon } from "@/components/Icon";
import { DrakoFace } from "@/components/DrakoFace";
import { NAV_GROUPS, NAV_ITEMS, type ViewId } from "@/app/navigation";
import { isDesktop } from "@/lib/bridge";

export function Sidebar({
  current,
  onNavigate,
  onSearch,
  version,
}: {
  current: ViewId;
  onNavigate: (view: ViewId) => void;
  onSearch: () => void;
  version: string;
}) {
  return (
    <nav className="sidebar" aria-label="Navegación principal">
      <div className="brand">
        <div className="brand-emblem" aria-hidden="true">
          <DrakoFace mood="neutral" size={36} alt="" />
        </div>
        <div className="brand-text">
          <span className="brand-name">Drako</span>
          <span className="brand-sub">Desk</span>
        </div>
      </div>

      <div className="nav nav-search">
        <button
          type="button"
          className="nav-item"
          onClick={onSearch}
          title="Buscar (Ctrl+K)"
        >
          <Icon name="search" />
          <span>Buscar</span>
          <kbd className="nav-kbd">Ctrl K</kbd>
        </button>
      </div>

      {NAV_GROUPS.map((group) => (
        <div className="nav" key={group.id}>
          <div className="nav-label">{group.label}</div>
          {NAV_ITEMS.filter((item) => item.group === group.id).map((item) => (
            <button
              key={item.id}
              type="button"
              className="nav-item"
              aria-current={current === item.id ? "page" : undefined}
              title={item.label}
              onClick={() => onNavigate(item.id)}
            >
              <Icon name={item.icon} />
              <span>{item.label}</span>
              <kbd className="nav-kbd">{item.shortcut}</kbd>
            </button>
          ))}
        </div>
      ))}

      <div className="sidebar-spacer" />

      <div className="sidebar-footer">
        <div className={`status-chip ${isDesktop ? "" : "is-browser"}`} title={isDesktop ? "Datos guardados en SQLite local" : "Datos temporales en el navegador"}>
          <span className="status-dot" />
          <span className="status-text">
            {isDesktop ? "Local · SQLite" : "Datos temporales"}
          </span>
          <span className="status-version">v{version}</span>
        </div>
      </div>
    </nav>
  );
}
