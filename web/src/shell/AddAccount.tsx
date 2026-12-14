import { type SyntheticEvent, useEffect, useMemo, useRef, useState } from 'react';
import type { Account, AccountPlacement, AccountType } from '@florin/shared';
import { ACCOUNT_TYPE_LABEL, ACCOUNT_TYPE_ORDER, ACCOUNT_TYPE_SINGULAR } from '../lib/format';
import { useAction } from '../lib/hooks';
import { useCompany } from '../state/company';
import { AccountPicker, type AccountPickerProps } from '../ui/AccountPicker';
import { Modal, useToast } from '../ui/overlay';
import { Button, Field, FormError, IconButton, Input, Notice, Select, Spinner } from '../ui/primitives';

/** "podcast ads" as someone types it in a search box becomes "Podcast Ads"; a name with its own capitals is left alone. */
const asName = (typed: string) => (/[A-Z]/.test(typed) ? typed : typed.replace(/(^|\s)([a-z])/g, (_, space: string, letter: string) => space + letter.toUpperCase()));

/**
 * The form for adding an account. Opened with a name already typed (from a category picker), it asks the
 * server where an account by that name belongs and fills in the type, parent and code, saying why; the
 * person can change any of it.
 */
export function AddAccountModal({
  existing,
  onClose,
  initialName,
  onCreated,
}: {
  existing: Account[];
  onClose: () => void;
  /** The name to start from; given, the rest of the form is filled in from it. */
  initialName?: string;
  onCreated?: (account: Account) => void;
}) {
  const { api, company, invalidate } = useCompany();
  const toast = useToast();
  const [type, setType] = useState<AccountType>('expense');
  const [code, setCode] = useState('');
  const [name, setName] = useState(() => asName(initialName?.trim() ?? ''));
  const [parentId, setParentId] = useState<string | null>(null);
  const [description, setDescription] = useState('');
  const action = useAction();

  const ask = !!initialName?.trim() && company.features.claude;
  const [placing, setPlacing] = useState(ask);
  const [placement, setPlacement] = useState<AccountPlacement | null>(null);
  /** Set once the person changes the type, code or parent themselves: a late answer must not undo that. */
  const touched = useRef(false);

  useEffect(() => {
    if (!ask) return;
    let gone = false;
    api
      .suggestAccount({ name: asName(initialName!.trim()) })
      .then(({ suggestion }) => {
        if (gone || !suggestion || touched.current) return;
        setPlacement(suggestion);
        setType(suggestion.type);
        setParentId(suggestion.parentId);
        setCode(suggestion.code);
      })
      // the form works without a suggestion
      .catch(() => undefined)
      .finally(() => !gone && setPlacing(false));
    return () => {
      gone = true;
    };
    // asked once, for the name the form opened with
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const taken = existing.some((a) => a.code === code.trim());
  // the next free code after the highest one of this type is a sensible default
  const suggestion = useMemo(() => {
    const codes = existing.filter((a) => a.type === type && /^\d+$/.test(a.code)).map((a) => Number(a.code));
    if (codes.length === 0) return '';
    let next = Math.max(...codes) + 10;
    const used = new Set(existing.map((a) => a.code));
    while (used.has(String(next))) next += 10;
    return String(next);
  }, [existing, type]);

  const submit = () =>
    action.run(async () => {
      const account = await api.createAccount({
        code: code.trim() || suggestion,
        name: name.trim(),
        type,
        // the suggested subtype describes the suggested type, and no other
        ...(placement && placement.type === type ? { subtype: placement.subtype } : {}),
        parentId,
        description: description.trim() || null,
      });
      invalidate('accounts');
      toast({ tone: 'success', title: `Added ${account.code} ${account.name}` });
      onCreated?.(account);
      onClose();
    });

  const ready = !!name.trim() && !!(code.trim() || suggestion) && !taken;
  const parent = placement?.parentId ? existing.find((a) => a.id === placement.parentId) : null;

  return (
    <Modal
      title="Add an account"
      onClose={onClose}
      busy={action.busy}
      footer={
        <>
          <Button onClick={onClose} disabled={action.busy}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="add-account" busy={action.busy} disabled={!ready}>
            Add account
          </Button>
        </>
      }
    >
      <form
        id="add-account"
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) void submit();
        }}
      >
        {placing && (
          <div className="notice notice-neutral" role="status">
            <Spinner size={16} />
            <div className="notice-body">
              <div className="notice-text">Working out where “{name.trim() || initialName}” belongs…</div>
            </div>
          </div>
        )}
        {placement && !placing && (
          <Notice
            tone="accent"
            icon="sparkle"
            title={`Ducat thinks this belongs in ${ACCOUNT_TYPE_LABEL[placement.type].toLowerCase()}${parent ? `, under ${parent.code} ${parent.name}` : ''}.`}
          >
            {placement.reason} The type, code and parent below are filled in to match; change anything that looks wrong.
          </Notice>
        )}
        <Field label="Type">
          <Select
            value={type}
            onChange={(e) => {
              touched.current = true;
              setType(e.target.value as AccountType);
              setParentId(null);
              // a code picked for another part of the chart does not follow the account to this one
              if (placement && code === placement.code) setCode('');
            }}
          >
            {ACCOUNT_TYPE_ORDER.map((t) => (
              <option key={t} value={t}>
                {ACCOUNT_TYPE_SINGULAR[t]}
              </option>
            ))}
          </Select>
        </Field>
        <div className="form-row">
          <Field label="Code" error={taken ? 'Another account already uses this code.' : null} className="field-narrow">
            <Input
              value={code}
              onChange={(e) => {
                touched.current = true;
                setCode(e.target.value);
              }}
              placeholder={suggestion || '6100'}
              maxLength={20}
            />
          </Field>
          <Field label="Name" className="grow">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Professional Services" maxLength={120} data-autofocus />
          </Field>
        </div>
        <Field label="Sub-account of" optional>
          <span className="toolbar-picker">
            <AccountPicker
              accounts={existing}
              value={parentId}
              onChange={(id) => {
                touched.current = true;
                setParentId(id);
              }}
              filter={(a) => a.type === type}
              placeholder="None"
            />
            {parentId && (
              <IconButton
                icon="x"
                label="Clear parent account"
                onClick={() => {
                  touched.current = true;
                  setParentId(null);
                }}
              />
            )}
          </span>
        </Field>
        <Field label="Description" optional>
          <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What belongs in this account" />
        </Field>
        <FormError message={action.error} />
      </form>
    </Modal>
  );
}

/**
 * An account picker for choosing a category. Typing a name no account has offers to create it: the form
 * opens with the name and a suggested place in the chart, and the new account is chosen once it is added.
 */
export function CategoryPicker(props: Omit<AccountPickerProps, 'onCreate'>) {
  const { accounts, canPost } = useCompany();
  const [creating, setCreating] = useState<string | null>(null);
  // the form is drawn elsewhere on the page but is still this picker's child to React: what happens in it
  // must not reach the row or card the picker sits in. Escape and Tab stay with the dialog, which listens on the document.
  const keep = (e: SyntheticEvent) => e.stopPropagation();
  return (
    <>
      <AccountPicker {...props} onCreate={canPost ? setCreating : undefined} />
      {creating !== null && (
        <span
          style={{ display: 'contents' }}
          onClick={keep}
          onDoubleClick={keep}
          onMouseDown={keep}
          onKeyDown={(e) => {
            if (e.key !== 'Escape' && e.key !== 'Tab') e.stopPropagation();
          }}
        >
          <AddAccountModal
            existing={accounts}
            initialName={creating}
            onClose={() => setCreating(null)}
            onCreated={(account) => props.onChange(account.id, account)}
          />
        </span>
      )}
    </>
  );
}
