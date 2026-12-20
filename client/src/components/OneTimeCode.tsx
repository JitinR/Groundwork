import { normalizeCode } from "../lib/oneTimeCode";
import { Input } from "./ui";

type Props = {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  autoFocus?: boolean;
  className?: string;
};

export function OneTimeCode({value, onChange, label = "6-digit code", ...props}: Props) {
  // Native maxlength truncates a formatted paste before onChange runs.
  const malformed = /[^0-9]/.test(value) || value.length > 6;
  return <Input {...props} label={label} aria-label={label} inputMode="numeric"
    autoComplete="one-time-code" placeholder="000000" pattern="[0-9]{6}" required
    value={value} onChange={e => onChange(normalizeCode(e.target.value))}
    error={malformed ? "Enter exactly six digits. Spaces and hyphens are OK." : undefined} />;
}
