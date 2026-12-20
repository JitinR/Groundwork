import { useState } from "react";
import { SignOutDialog } from "./SignOutDialog";

const warnings = {
  picker: "On a shared device, close other Groundwork tabs before handing it over. Downloaded files stay on the device.",
  trial: "Signing out clears this practice drawing, its versions and any feedback in the tab. Download anything you need first. Downloads stay on the device.",
  temporary: "Signing out clears the temporary drawing and versions. Download anything you need first. Downloads stay on the device.",
  local: "Save or download your changes before signing out. Local studio drawings and versions are separate from account copies. They stay available to other users of this browser profile.",
};

export function StudioSignOut({ mode, disabled }: { mode: keyof typeof warnings; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  // The protected route returns to login once the server confirms logout.
  return <>
    <button type="button" className={mode === "picker" ? "trial-signout" : "cad-button"}
      aria-haspopup="dialog" disabled={disabled} onClick={() => setOpen(true)}>Sign out</button>
    <SignOutDialog practice={mode==="trial"} open={open} notice={warnings[mode]} onClose={close} onSignedOut={close} />
  </>;
}
