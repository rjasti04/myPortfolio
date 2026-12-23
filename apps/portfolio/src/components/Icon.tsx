interface IconProps {
  /** A Font Awesome name in the vendored subset. Any other renders as nothing. */
  name: string;
  set?: "fas" | "far" | "fab";
  className?: string;
  id?: string;
}

/** Always decorative: the control or text beside it carries the meaning. */
export function Icon({ name, set = "fas", className, id }: IconProps) {
  const classes = `${set} fa-${name}`;
  return <i className={className ? `${classes} ${className}` : classes} id={id} aria-hidden="true" />;
}
