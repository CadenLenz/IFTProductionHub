import { Autocomplete, CircularProgress, TextField } from "@mui/material";

export const DEFAULT_SEARCH_RESULT_LIMIT = 50;

export function filterSearchableRecords<T>(
  records: T[],
  query: string,
  getSearchText: (record: T) => string,
  limit = DEFAULT_SEARCH_RESULT_LIMIT
) {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const matches = normalizedQuery
    ? records.filter((record) => getSearchText(record).toLocaleLowerCase().includes(normalizedQuery))
    : records;
  return matches.slice(0, limit);
}

export function SearchableRecordSelect<T extends { id: string }>({
  records,
  value,
  onChange,
  getOptionLabel,
  getSearchText = getOptionLabel,
  label,
  placeholder,
  className,
  required = false,
  loading = false,
  error = "",
  emptyText = "No records match your search.",
  resultLimit = DEFAULT_SEARCH_RESULT_LIMIT,
  hideResultLimitHelper = false
}: {
  records: T[];
  value: string;
  onChange: (recordId: string) => void;
  getOptionLabel: (record: T) => string;
  getSearchText?: (record: T) => string;
  label: string;
  placeholder?: string;
  className?: string;
  required?: boolean;
  loading?: boolean;
  error?: string;
  emptyText?: string;
  resultLimit?: number;
  hideResultLimitHelper?: boolean;
}) {
  const selectedRecord = records.find((record) => record.id === value) ?? null;

  return (
    <Autocomplete
      className={className}
      options={records}
      value={selectedRecord}
      onChange={(_event, record) => onChange(record?.id ?? "")}
      filterOptions={(options, state) => filterSearchableRecords(options, state.inputValue, getSearchText, resultLimit)}
      getOptionLabel={getOptionLabel}
      isOptionEqualToValue={(option, selected) => option.id === selected.id}
      loading={loading}
      loadingText={`Loading ${label.toLocaleLowerCase()}...`}
      noOptionsText={error || emptyText}
      renderInput={(params) => (
        <TextField
          {...params}
          label={label}
          placeholder={placeholder}
          required={required}
          size="small"
          error={Boolean(error)}
          helperText={error || (hideResultLimitHelper ? undefined : `Type to search. Showing up to ${resultLimit} matches.`)}
          inputProps={{ ...params.inputProps, "aria-label": `Search ${label.toLocaleLowerCase()}` }}
          slotProps={{
            input: {
              ...params.InputProps,
              endAdornment: (
                <>
                  {loading ? <CircularProgress color="inherit" size={18} /> : null}
                  {params.InputProps.endAdornment}
                </>
              )
            }
          }}
        />
      )}
    />
  );
}
