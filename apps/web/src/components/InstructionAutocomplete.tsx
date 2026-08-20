import type { Instruction } from "../types/domain";
import { filterSearchableRecords, SearchableRecordSelect } from "./SearchableRecordSelect";

export function instructionOptionLabel(instruction: Instruction) {
  return `${instruction.assemblyNumber} - ${instruction.title}`;
}

export function filterInstructionOptions(instructions: Instruction[], query: string) {
  return filterSearchableRecords(instructions, query, instructionSearchText);
}

export function instructionSearchText(instruction: Instruction) {
  return [instruction.assemblyNumber, instruction.partNumber, instruction.title, instruction.description, instruction.jobType]
    .filter(Boolean)
    .join(" ");
}

export function InstructionAutocomplete({
  instructions,
  value,
  onChange,
  label,
  className,
  placeholder = "Search by assembly number or name...",
  required = false,
  loading = false,
  error = "",
  hideResultLimitHelper = false
}: {
  instructions: Instruction[];
  value: string;
  onChange: (instructionId: string) => void;
  label: string;
  className?: string;
  placeholder?: string;
  required?: boolean;
  loading?: boolean;
  error?: string;
  hideResultLimitHelper?: boolean;
}) {
  return (
    <SearchableRecordSelect
      className={className}
      records={instructions}
      value={value}
      onChange={onChange}
      getOptionLabel={instructionOptionLabel}
      getSearchText={instructionSearchText}
      label={label}
      placeholder={placeholder}
      required={required}
      loading={loading}
      error={error}
      emptyText="No work instructions match your search."
      hideResultLimitHelper={hideResultLimitHelper}
    />
  );
}
