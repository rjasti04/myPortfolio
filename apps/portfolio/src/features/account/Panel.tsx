import type { ComponentProps, ReactNode } from "react";
import { Icon } from "@/components/Icon";
import { type PanelName, showPanel, useAccountView } from "./view";

export const titleId = (panel: PanelName) => (panel === "login" ? "auth-modal-title" : `auth-title-${panel}`);

interface PanelProps extends Omit<ComponentProps<"div">, "title"> {
  name: PanelName;
  title: ReactNode;
  titleClass?: string;
  subtitle?: string;
}

/** All of them are in the page. The stylesheet shows the active one. */
export function Panel({ name, title, titleClass, subtitle, children, ...rest }: PanelProps) {
  const isActive = useAccountView().panel === name;
  return (
    <div className={isActive ? "auth-tab-content active" : "auth-tab-content"} id={`auth-tab-${name}`} {...rest}>
      <h3 id={titleId(name)} className={titleClass}>
        {title}
      </h3>
      {subtitle && <p className="auth-modal-subtitle">{subtitle}</p>}
      {children}
    </div>
  );
}

export const BackToSignIn = ({ id }: { id: string }) => (
  <div className="back-to-login-wrapper">
    <button type="button" className="back-to-login-btn" id={id} onClick={() => showPanel("login")}>
      <Icon name="arrow-left" /> Back to sign in
    </button>
  </div>
);
