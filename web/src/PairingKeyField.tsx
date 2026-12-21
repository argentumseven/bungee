type Props = {
  id: string;
  label: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
};

export function PairingKeyField({ id, label, value, disabled, onChange }: Props) {
  return <div className="pairing-key">
    <div className="pairing-key-heading">
      <label htmlFor={id}>{label}</label>
      <span id={id + "-count"}>{value.length} / 44</span>
    </div>
    <textarea id={id} rows={1} required disabled={disabled} dir="ltr" aria-describedby={id + "-count"}
      placeholder="Paste the key from Bungee" autoComplete="off" autoCorrect="off" autoCapitalize="off"
      spellCheck={false} value={value} onChange={event => onChange(event.target.value.replace(/[\r\n]/g, ""))} />
  </div>;
}
