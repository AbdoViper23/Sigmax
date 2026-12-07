import { useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { isContractAddress } from "@/lib/address";

/**
 * Open any vault by its contract address: for an account that was proposed as a vault's new owner
 * (the vault is not theirs yet, so it is not listed), or to look at someone else's vault.
 */
export function OpenVaultForm() {
  const id = useId();
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const [tried, setTried] = useState(false);
  const t = text.trim();
  const error = t === "" ? (tried ? "Enter a vault's contract address." : null) : isContractAddress(t) ? null : "Enter a vault's contract address: 56 characters starting with C.";

  const open = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (t === "" || !isContractAddress(t)) return;
    void navigate({ to: "/portfolio/$vault", params: { vault: t } });
  };

  const fid = `${id}-vault`;
  return (
    <form onSubmit={open} noValidate data-testid="open-vault-form">
      <Field data-invalid={error ? true : undefined}>
        <FieldLabel htmlFor={fid}>Open a vault by address</FieldLabel>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            id={fid}
            name="vault"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="C…"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={error ? true : undefined}
            aria-describedby={`${fid}-hint${error ? ` ${fid}-error` : ""}`}
            className="font-mono text-sm"
          />
          <Button type="submit" variant="outline">
            Open
          </Button>
        </div>
        <FieldDescription id={`${fid}-hint`}>For example a vault whose owner proposed you as its new owner: open it to accept.</FieldDescription>
        {error && <FieldError id={`${fid}-error`}>{error}</FieldError>}
      </Field>
    </form>
  );
}
