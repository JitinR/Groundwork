export const sample = Object.freeze({ widthM: 12, depthM: 8, heightM: 3 });

const minSizeM = 2;
const maxSizeM = 30;
const metresToDisplay = unit => unit === 'mm' ? 1000 : unit === 'ft' ? 1 / 0.3048 : 1;
const unitNames = { m: 'metres', mm: 'millimetres', ft: 'feet' };
const partitions = { none: 0, half: 0.5, sixty: 0.6 };
const format = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });

export function previewMetrics(unit = 'm', room = sample) {
  const factor = metresToDisplay(unit);
  return { width: room.widthM * factor, depth: room.depthM * factor, height: room.heightM * factor, area: room.widthM * room.depthM * factor ** 2 };
}

function inputValue(metres, unit) {
  return String(Number((metres * metresToDisplay(unit)).toFixed(6)));
}

export function previewInputValues(room, unit) {
  return {
    width: inputValue(room.widthM, unit), depth: inputValue(room.depthM, unit),
    min: inputValue(minSizeM, unit), max: inputValue(maxSizeM, unit),
  };
}

export function applyPreviewDimensions(room, unit, { width, depth }) {
  const factor = metresToDisplay(unit);
  const parseDimension = (current, value) => {
    if (value === inputValue(current, unit)) return current;
    if (!value.trim()) return Number.NaN;
    const metres = Number(value) / factor;
    // Converted numeric inputs display six decimals. Accept a rounded boundary in any unit.
    if (!Number.isFinite(metres) || metres < minSizeM - 0.0000002 || metres > maxSizeM + 0.0000002) return Number.NaN;
    return Math.max(minSizeM, Math.min(maxSizeM, metres));
  };
  const widthM = parseDimension(room.widthM, width);
  const depthM = parseDimension(room.depthM, depth);
  const invalid = [];
  if (!Number.isFinite(widthM)) invalid.push('width');
  if (!Number.isFinite(depthM)) invalid.push('depth');
  return { room: invalid.length ? room : { ...room, widthM, depthM }, invalid };
}

export function previewDrawing(room, unit, view, partition) {
  const metrics = previewMetrics(unit, room);
  const isPlan = view === 'plan';
  const ratio = partitions[partition] ?? 0;
  const zoneAreas = ratio ? [metrics.area * ratio, metrics.area * (1 - ratio)] : [];
  const vertical = isPlan ? room.depthM : room.heightM;
  const scale = Math.min(450 / room.widthM, 232 / vertical);
  const width = room.widthM * scale;
  const height = vertical * scale;
  const x = (640 - width) / 2;
  const y = (316 - height) / 2;
  const right = x + width;
  const bottom = y + height;
  const centre = y + height / 2;
  const secondLabelX = x - 41;
  const splitX = x + width * ratio;
  const units = unitNames[unit];
  const description = [
    `Room width ${format.format(metrics.width)} ${units}, depth ${format.format(metrics.depth)} ${units}, height ${format.format(metrics.height)} ${units} and footprint ${format.format(metrics.area)} square ${units}.`,
    ratio ? `Partition at ${ratio * 100}% of the width. Left area ${format.format(zoneAreas[0])} and right area ${format.format(zoneAreas[1])} square ${units}.` : 'No partition.',
    isPlan ? '' : 'The section shows the outer room profile.',
  ].filter(Boolean).join(' ');
  return {
    metrics,
    zoneAreas,
    title: `Schematic room ${view}`,
    description,
    outline: { x, y, width, height },
    dimensions: `M${x} ${bottom + 18}H${right}M${x - 24} ${y}V${bottom}`,
    partition: isPlan && ratio ? `M${splitX} ${y}V${bottom}` : '',
    labelWidth: { y: bottom + 46, text: `${format.format(metrics.width)} ${unit}` },
    labelSecond: { x: secondLabelX, y: centre, transform: `rotate(-90 ${secondLabelX} ${centre})`, text: `${format.format(isPlan ? metrics.depth : metrics.height)} ${unit}` },
  };
}

function mountPreview(form) {
  const byId = id => document.getElementById(id);
  const tools = byId('sample-tools');
  const units = byId('sample-units');
  const fields = { width: byId('sample-width'), depth: byId('sample-depth') };
  const partition = byId('sample-partition');
  const plan = byId('plan-view');
  const section = byId('section-view');
  const status = byId('sample-status');
  const drawing = byId('sample-drawing');
  let room = sample;
  let unit = 'm';
  let view = 'plan';

  function syncInputs() {
    const values = previewInputValues(room, unit);
    for (const [name, field] of Object.entries(fields)) {
      field.value = values[name];
      field.min = values.min;
      field.max = values.max;
      byId(`sample-${name}-label`).textContent = `Room ${name} (${unit})`;
    }
    byId('sample-limits').textContent = `Width and depth can each be ${values.min} to ${values.max} ${unit}.`;
  }

  function updateInputs(focusInvalid = false) {
    const next = applyPreviewDimensions(room, unit, { width: fields.width.value, depth: fields.depth.value });
    for (const [name, field] of Object.entries(fields)) {
      const invalid = next.invalid.includes(name);
      byId(`sample-${name}-error`).textContent = invalid ? `Enter a valid room ${name}.` : '';
      if (invalid) field.setAttribute('aria-invalid', 'true');
      else field.removeAttribute('aria-invalid');
    }
    if (next.invalid.length) {
      status.textContent = 'Check the dimensions. The drawing retains its last applied size.';
      if (focusInvalid) fields[next.invalid[0]].focus();
      return false;
    }
    room = next.room;
    return true;
  }

  function setDrawingAttributes(id, { text, ...attributes }) {
    const element = byId(id);
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
    if (text !== undefined) element.textContent = text;
  }

  const edit = byId('sample-edit');
  edit?.addEventListener('click', event => {
    if (!updateInputs(true)) { event.preventDefault(); return; }
    syncInputs();
    draw();
  });
  function draw() {
    if (edit) edit.href = '/design#room?' + new URLSearchParams({
      w: String(room.widthM), d: String(room.depthM), split: partition.value, unit
    });
    const model = previewDrawing(room, unit, view, partition.value);
    setDrawingAttributes('sample-outline', model.outline);
    setDrawingAttributes('sample-dimensions', { d: model.dimensions });
    setDrawingAttributes('sample-partition-line', { d: model.partition });
    setDrawingAttributes('width-label', model.labelWidth);
    setDrawingAttributes('second-label', model.labelSecond);
    byId('sample-caption').textContent = model.title;
    byId('sample-description').textContent = model.description;
    byId('sample-area').textContent = `${format.format(model.metrics.area)} ${unit}²`;
    byId('sample-height').textContent = `${format.format(model.metrics.height)} ${unit}`;
    byId('sample-zones').hidden = !model.zoneAreas.length;
    byId('sample-zone-areas').textContent = model.zoneAreas.map(area => `${format.format(area)} ${unit}²`).join(' / ');
    plan.setAttribute('aria-pressed', String(view === 'plan'));
    section.setAttribute('aria-pressed', String(view === 'section'));
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!updateInputs(true)) return;
    syncInputs();
    draw();
    status.textContent = 'Dimensions applied.';
  });
  units.addEventListener('change', () => {
    if (!updateInputs()) {
      units.value = unit;
      return;
    }
    unit = units.value;
    syncInputs();
    draw();
    status.textContent = `Dimensions shown in ${unitNames[unit]}.`;
  });
  function showView(next) {
    view = next;
    draw();
  }
  plan.addEventListener('click', () => showView('plan'));
  section.addEventListener('click', () => showView('section'));
  partition.addEventListener('change', draw);
  byId('sample-reset').addEventListener('click', () => {
    room = sample;
    unit = units.value = 'm';
    partition.value = 'none';
    view = 'plan';
    syncInputs();
    updateInputs();
    draw();
    status.textContent = 'Sample reset.';
  });
  byId('sample-download').addEventListener('click', () => {
    if (!updateInputs(true)) return;
    syncInputs();
    draw();
    const svg = drawing.cloneNode(true);
    svg.setAttribute('width', '640');
    svg.setAttribute('height', '360');
    const file = new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml;charset=utf-8' });
    const href = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = href;
    link.download = `groundwork-room-${view}-concept.svg`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 30000);
    status.textContent = `Schematic ${view} SVG download started.`;
  });

  units.value = unit;
  partition.value = 'none';
  syncInputs();
  draw();
  tools.disabled = false;
}

if (typeof document !== 'undefined' && document.documentElement.dataset.groundworkDevice === 'desktop') {
  const form = document.getElementById('sample-form');
  if (form) mountPreview(form);
}
