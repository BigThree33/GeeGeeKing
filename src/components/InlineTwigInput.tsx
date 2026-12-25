import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";

interface InlineTwigInputProps {
  parentTitle: string;
  disabled: boolean;
  onAddTwig: (title: string) => Promise<boolean>;
  onClose: () => void;
}

export function InlineTwigInput({
  parentTitle,
  disabled,
  onAddTwig,
  onClose,
}: InlineTwigInputProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");

  useEffect(() => {
    inputRef.current?.focus();
    const raf = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(raf);
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const clean = value.trim();
    if (!clean) {
      onClose();
      return;
    }
    if (await onAddTwig(clean)) {
      setValue("");
      window.requestAnimationFrame(() => inputRef.current?.focus());
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.key === "Enter" && event.nativeEvent.isComposing) {
      event.preventDefault();
    }
  }

  return (
    <form className="inline-twig-form" onSubmit={handleSubmit}>
      <span className="twig-branch-line" aria-hidden="true" />
      <input
        ref={inputRef}
        value={value}
        disabled={disabled}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={`为「${parentTitle.slice(0, 8)}」加细柴，回车连添`}
        aria-label={`为 ${parentTitle} 新增子任务`}
        autoComplete="off"
      />
      <button type="submit" className="twig-inline-btn primary" disabled={disabled || !value.trim()}>
        添
      </button>
      <button
        type="button"
        className="twig-inline-btn"
        aria-label="收起子任务输入框"
        onClick={onClose}
      >
        ×
      </button>
    </form>
  );
}
