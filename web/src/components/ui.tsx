import { Button as AriaButton, Input, Label, Text, TextField } from "react-aria-components";
import type { ButtonProps, InputProps } from "react-aria-components";
import { useId } from "react";
import type { ComponentPropsWithRef, ReactNode } from "react";

export function Button({ className = "", ...props }: ButtonProps) {
  return <AriaButton {...props} className={`ob-button ${className}`} />;
}

export function Field({ label, help, error, ...props }: InputProps & { label: string; help?: string; error?: string }) {
  return <TextField className="ob-field" isInvalid={Boolean(error)}>
    <div className="ob-field-outline"><Label>{label}</Label><Input {...props} /></div>
    {(error || help) && <Text slot={error ? "errorMessage" : "description"} className={error ? "ob-field-error" : "ob-field-help"}>{error || help}</Text>}
  </TextField>;
}

export function SelectField({ label, children, id, ...props }: ComponentPropsWithRef<"select"> & { label: string }) {
  const generatedId = useId();
  const fieldId = id ?? generatedId;
  return <div className="ob-field ob-field-outline ob-select-field">
    <label htmlFor={fieldId}>{label}</label>
    <select id={fieldId} {...props}>{children}</select>
  </div>;
}

export function PageHeading({ title, mobileTitle, language, back, action }: {
  title: string;
  mobileTitle?: string;
  language: "en" | "ru";
  back?: ReactNode;
  action?: ReactNode;
}) {
  return <header className="ob-page-heading ob-mobile-app-bar">
    {back}
    <div className="ob-heading-copy">
      <h1>{mobileTitle ? <><span className="ob-heading-desktop">{title}</span><span className="ob-heading-mobile">{mobileTitle}</span></> : title}</h1>
      <p>{language === "ru" ? "Личный бюджет · всё важное в одном месте" : "Personal budget · everything that matters"}</p>
    </div>
    {action}
  </header>;
}
