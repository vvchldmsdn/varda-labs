'use client';

import { Check, Plus } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { Button, Field, Select, SectionTitle } from '@/components/cairn-ui';
import { translate, type Locale } from '@/lib/i18n/locale';
import styles from './management-workbench.module.css';

type Item = { id: string; name: string; meta: string; group: string; content: ReactNode };
type Props = { label: string; items: readonly Item[]; create?: ReactNode; locale?: Locale; initialItem?: string | null };

/** Hidden panels stay mounted so changing items never discards a form. */
export function ManagementWorkbench({label, items, create, locale = 'ko', initialItem}: Props) {
  const id = useId();
  const [selected, setSelected] = useState(initialItem ?? items[0]?.id ?? 'create');
  const current = items.some(item => item.id === selected) || (selected === 'create' && create)
    ? selected : items[0]?.id ?? 'create';
  const groups = [...new Set(items.map(item => item.group))].map(group => ({
    group, members: items.filter(item => item.group === group),
  }));
  const t = (ko: string, en: string) => translate(locale, ko, en);
  const choose = t(label + ' 선택', 'Select ' + label.toLowerCase());
  const createLabel = t('새 ' + label + ' 만들기', 'Create ' + label.toLowerCase());

  function selectItem(next: string, keyboard: boolean) {
    setSelected(next);
    if (typeof document === 'undefined') return;
    requestAnimationFrame(() => {
      const panel = document.getElementById(id + '-' + next);
      if (!panel || panel.hidden) return;
      if (keyboard) panel.focus({ preventScroll: true });
      // A previously expanded form may have pushed the editor above the sticky header.
      const editor = panel.parentElement;
      if (editor && editor.getBoundingClientRect().top < 76) editor.scrollIntoView({ block: 'start' });
    });
  }

  return <div className={styles.layout}>
    <aside className={styles.list} aria-label={t(label + ' 목록', label + ' list')}>
      <Field presentation="bare" className={styles.mobileSelect}>{choose}
        <Select value={current} onChange={e => setSelected(e.target.value)}>
          {create && <option value="create">{createLabel}</option>}
          {groups.map(({group, members}) => <optgroup key={group} label={group}>
            {members.map(item => <option key={item.id} value={item.id}>{item.name} · {item.meta}</option>)}
          </optgroup>)}
        </Select>
      </Field>
      <nav className={styles.desktopList} aria-label={choose}>
        {create && <Button variant="bare" className={styles.create} type="button" aria-current={current === 'create' ? 'true' : undefined}
          aria-controls={id + '-create'} onClick={event => selectItem('create', event?.detail === 0)}>
          <Plus size={18} aria-hidden />{createLabel}
        </Button>}
        {groups.map(({group, members}) => <section key={group}>
          <SectionTitle level="h3">{group} <span>{members.length}</span></SectionTitle>
          {members.map(item => <Button variant="bare" key={item.id} type="button"
            aria-current={current === item.id ? 'true' : undefined} aria-controls={id + '-' + item.id}
            onClick={event => selectItem(item.id, event?.detail === 0)}>
            <strong>{item.name}</strong>
            <small>{item.meta}</small>
            {current === item.id && <Check size={18} aria-hidden />}
          </Button>)}
        </section>)}
      </nav>
    </aside>
    <div className={styles.detail}>
      {create && <section id={id + '-create'} hidden={current !== 'create'} aria-label={createLabel} tabIndex={-1}>{create}</section>}
      {items.map(item => <section id={id + '-' + item.id} key={item.id} hidden={current !== item.id}
        aria-label={t(item.name + ' 편집', 'Edit ' + item.name)} tabIndex={-1}>{item.content}</section>)}
      {!items.length && !create && <p>{t('표시할 ' + label + '이 없습니다.', 'No records to display.')}</p>}
    </div>
  </div>;
}
