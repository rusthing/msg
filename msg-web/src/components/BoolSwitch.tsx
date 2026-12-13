import { useEffect, useState } from "react";
import { Switch } from "@/components/ui/primitives";
import { useConfirm, useToast } from "@/components/ui/overlay";
import { errorMessage } from "@/utils/format";

interface BoolSwitchProps {
  value: boolean;
  onToggle: (next: boolean) => Promise<void>;
  confirmContent?: string;
  onText?: string;
  offText?: string;
  label?: string;
}

export default function BoolSwitch({ value, onToggle, confirmContent, onText, offText, label }: BoolSwitchProps) {
  const toast = useToast();
  const confirm = useConfirm();
  const [checked, setChecked] = useState(value);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => setChecked(value), [value]);

  const submit = async (next: boolean) => {
    setChecked(next);
    setSubmitting(true);
    try {
      await onToggle(next);
    } catch (reason) {
      setChecked(!next);
      toast.error(errorMessage(reason));
    } finally {
      setSubmitting(false);
    }
  };

  const handleChange = async (next: boolean) => {
    if (confirmContent && !next) {
      const accepted = await confirm({
        title: confirmContent,
        confirmText: "确认",
        tone: "danger",
      });
      if (!accepted) return;
    }
    await submit(next);
  };

  return (
    <Switch
      size="sm"
      checked={checked}
      disabled={submitting}
      onChange={(next) => void handleChange(next)}
      onText={onText}
      offText={offText}
      label={label}
    />
  );
}
