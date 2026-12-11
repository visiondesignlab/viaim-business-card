/* Adapted from Oliur Cards Select (MIT). See cards-ui.LICENSE. */
import React from 'react';
import { createRoot } from 'react-dom/client';
import * as Select from '@radix-ui/react-select';
import { ChevronDown, ChevronUp } from 'lucide-react';

function CardsSelect({ label, options, value, onValueChange, size, placeholder, disabled, dialog }) {
  return (
    <Select.Root value={value} onValueChange={onValueChange} disabled={disabled}>
      <Select.Trigger data-slot="select-trigger" data-size={size} aria-label={label}>
        <Select.Value placeholder={placeholder} />
        <Select.Icon asChild><ChevronDown aria-hidden="true" /></Select.Icon>
      </Select.Trigger>
      <Select.Portal container={dialog}>
        <Select.Content data-slot="select-content" position="popper" sideOffset={8}
          align="start" collisionPadding={12}>
          <Select.ScrollUpButton data-slot="select-scroll">
            <ChevronUp aria-hidden="true" />
          </Select.ScrollUpButton>
          <Select.Viewport data-slot="select-viewport">
            {options.map(option => (
              <Select.Item key={option.value} value={option.value} data-slot="select-item">
                <Select.ItemText>{option.label}</Select.ItemText>
              </Select.Item>
            ))}
          </Select.Viewport>
          <Select.ScrollDownButton data-slot="select-scroll">
            <ChevronDown aria-hidden="true" />
          </Select.ScrollDownButton>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
}

export function mountSelect(host, config) {
  const root = createRoot(host);
  const dialog = host.closest('dialog') ?? undefined;
  let props = { value: '', options: [], size: 'medium', ...config };

  function render() {
    root.render(<CardsSelect {...props} dialog={dialog} onValueChange={value => {
      props = { ...props, value };
      render();
      props.change?.(value);
    }} />);
  }
  render();
  return {
    get value() { return props.value; },
    update(next) {
      props = { ...props, ...next };
      render();
    },
    focus() { host.querySelector('button')?.focus(); },
    destroy() { root.unmount(); }
  };
}
