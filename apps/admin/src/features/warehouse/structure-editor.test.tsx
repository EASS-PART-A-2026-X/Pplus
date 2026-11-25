import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { getTool, resetTool } from './build/tool';
import { DocksEditor, FloorEditor, ZonesEditor } from './structure-editor';
import type { Layout } from './model';

const layout = (): Layout => ({
  width: 20,
  depth: 16,
  slotCapacity: 10,
  assign: {},
  zones: [
    { id: 'a', name: 'שקיות', color: '#0F6E56', x: 1, z: 1, w: 8, d: 6 },
    { id: 'b', name: 'כוסות', color: '#3B6FB6', x: 11, z: 1, w: 8, d: 6 },
  ],
  racks: [{ id: 'r1', code: 'A-01', zoneId: 'a', kind: 'rack', x: 4, z: 3, rot: 0, bays: 2, levels: 1 }],
  docks: [
    { id: 'd1', label: 'רמפה 1', x: 4 },
    { id: 'd2', label: 'רמפה 2', x: 12 },
  ],
});

describe('ZonesEditor', () => {
  it('lists the zones with their size and position fields', () => {
    render(<ZonesEditor layout={layout()} apply={() => true} onFocusZone={() => {}} />);
    expect(screen.getByRole('listitem', { name: 'אזור שקיות' })).toBeInTheDocument();
    expect(within(screen.getByRole('listitem', { name: 'אזור שקיות' })).getByLabelText('רוחב')).toHaveValue('8');
  });

  it('adds a zone, and the "draw" button switches to the zone tool', async () => {
    const apply = vi.fn(() => true);
    const user = userEvent.setup();
    render(<ZonesEditor layout={layout()} apply={apply} onFocusZone={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'הוסף אזור' }));
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
    await user.click(screen.getByRole('button', { name: /צייר/ }));
    expect(getTool()).toEqual({ kind: 'zone' });
    resetTool();
  });

  it('renaming a zone commits on Enter; a refused rename snaps back', async () => {
    const apply = vi.fn(() => true);
    const user = userEvent.setup();
    render(<ZonesEditor layout={layout()} apply={apply} onFocusZone={() => {}} />);
    const name = screen.getAllByLabelText('שם האזור')[0]!;
    await user.clear(name);
    await user.type(name, 'מדפים{Enter}');
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
  });

  it('a refused rename snaps the name back to the stored one', async () => {
    const apply = vi.fn(() => false);
    const user = userEvent.setup();
    render(<ZonesEditor layout={layout()} apply={apply} onFocusZone={() => {}} />);
    const name = screen.getAllByLabelText('שם האזור')[0] as HTMLInputElement;
    await user.clear(name);
    await user.type(name, 'x');
    fireEvent.blur(name);
    expect(name).toHaveValue('שקיות');
  });

  it('Escape in the name restores the stored name; an unchanged name does not commit', async () => {
    const apply = vi.fn(() => true);
    const user = userEvent.setup();
    render(<ZonesEditor layout={layout()} apply={apply} onFocusZone={() => {}} />);
    const name = screen.getAllByLabelText('שם האזור')[0] as HTMLInputElement;
    await user.type(name, 'zz');
    fireEvent.keyDown(name, { key: 'Escape' });
    expect(name).toHaveValue('שקיות');
    fireEvent.blur(name);
    expect(apply).not.toHaveBeenCalled();
  });

  it('a changed colour is applied', () => {
    const apply = vi.fn(() => true);
    render(<ZonesEditor layout={layout()} apply={apply} onFocusZone={() => {}} />);
    fireEvent.change(screen.getByLabelText('צבע האזור שקיות'), { target: { value: '#ff0000' } });
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
  });

  it('a size or position typed in is applied on leaving; arrows step it by half a metre', () => {
    const apply = vi.fn(() => true);
    render(<ZonesEditor layout={layout()} apply={apply} onFocusZone={() => {}} />);
    const width = screen.getAllByLabelText('רוחב')[0] as HTMLInputElement;
    fireEvent.change(width, { target: { value: '9,5' } });
    fireEvent.blur(width);
    expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ ok: true }));
    fireEvent.keyDown(width, { key: 'ArrowUp' });
    expect(apply).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(width, { key: 'Escape' });
    expect(width).toHaveValue('8');
  });

  it('an unchanged or invalid number is not applied', () => {
    const apply = vi.fn(() => true);
    render(<ZonesEditor layout={layout()} apply={apply} onFocusZone={() => {}} />);
    const depth = screen.getAllByLabelText('עומק')[0] as HTMLInputElement;
    fireEvent.blur(depth);
    fireEvent.change(depth, { target: { value: 'abc' } });
    fireEvent.blur(depth);
    expect(apply).not.toHaveBeenCalled();
  });

  it('a refused number snaps back to the stored value', () => {
    const apply = vi.fn(() => false);
    render(<ZonesEditor layout={layout()} apply={apply} onFocusZone={() => {}} />);
    const left = screen.getAllByLabelText('משמאל')[0] as HTMLInputElement;
    fireEvent.change(left, { target: { value: '50' } });
    fireEvent.blur(left);
    expect(left).toHaveValue('1');
    fireEvent.keyDown(left, { key: 'ArrowUp' });
    expect(apply).toHaveBeenCalled();
  });

  it('removing a zone and focusing one on the map are both offered per zone', async () => {
    const apply = vi.fn(() => true);
    const focus = vi.fn();
    const user = userEvent.setup();
    render(<ZonesEditor layout={layout()} apply={apply} onFocusZone={focus} />);
    await user.click(screen.getByRole('button', { name: 'הסר את שקיות' }));
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ ok: false }));
    await user.click(screen.getByRole('button', { name: 'הצג את שקיות במפה' }));
    expect(focus).toHaveBeenCalledWith('a');
  });
});

describe('DocksEditor', () => {
  it('lists the docks and draws them on the front wall', () => {
    render(<DocksEditor layout={layout()} apply={() => true} />);
    expect(screen.getByRole('img', { name: 'הרמפות לאורך הקיר הקדמי' })).toBeInTheDocument();
    expect(screen.getByDisplayValue('רמפה 2')).toBeInTheDocument();
  });

  it('adds a dock, switches to placing one on the map, and removes one', async () => {
    const apply = vi.fn(() => true);
    const user = userEvent.setup();
    render(<DocksEditor layout={layout()} apply={apply} />);
    await user.click(screen.getByRole('button', { name: 'הוסף רמפה' }));
    expect(apply).toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: /במפה/ }));
    expect(getTool()).toEqual({ kind: 'dock' });
    resetTool();
    await user.click(screen.getByRole('button', { name: 'הסר את רמפה 1' }));
    expect(apply).toHaveBeenCalledTimes(2);
  });

  it('renaming and moving a dock apply through the dock rules', async () => {
    const apply = vi.fn(() => true);
    const user = userEvent.setup();
    render(<DocksEditor layout={layout()} apply={apply} />);
    const label = screen.getByDisplayValue('רמפה 1');
    await user.clear(label);
    await user.type(label, 'שער{Enter}');
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
    fireEvent.change(screen.getAllByLabelText('מטרים משמאל')[0]!, { target: { value: '6' } });
    fireEvent.blur(screen.getAllByLabelText('מטרים משמאל')[0]!);
    expect(apply).toHaveBeenCalledTimes(2);
  });

  it('with no docks the list says so', () => {
    render(<DocksEditor layout={{ ...layout(), docks: [] }} apply={() => true} />);
    expect(screen.getByText('אין רמפות עדיין')).toBeInTheDocument();
  });
});

describe('FloorEditor', () => {
  it('resizes the floor from its two fields', () => {
    const apply = vi.fn(() => true);
    render(<FloorEditor layout={layout()} apply={apply} onFocusZone={() => {}} />);
    fireEvent.change(screen.getByLabelText('רוחב (מ׳)'), { target: { value: '24' } });
    fireEvent.blur(screen.getByLabelText('רוחב (מ׳)'));
    expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ ok: true }));
    fireEvent.change(screen.getByLabelText('עומק (מ׳)'), { target: { value: '20' } });
    fireEvent.blur(screen.getByLabelText('עומק (מ׳)'));
    expect(apply).toHaveBeenCalledTimes(2);
  });

  it('the plan is clickable per zone, and it names the floor size', async () => {
    const focus = vi.fn();
    const user = userEvent.setup();
    render(<FloorEditor layout={layout()} apply={() => true} onFocusZone={focus} />);
    const plan = screen.getByRole('img', { name: /תוכנית הרצפה, 20 על 16/ });
    expect(plan).toBeInTheDocument();
    const zone = plan.querySelector('rect[fill="#3B6FB6"]') as SVGRectElement;
    await user.click(zone);
    expect(focus).toHaveBeenCalledWith('b');
  });
});
