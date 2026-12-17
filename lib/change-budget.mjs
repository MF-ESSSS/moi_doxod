import { apply, merge, validate, validDate } from '../public/model.js';

export function changeData(current, change) {
  switch (change?.action) {
    case 'create': return current ?? validate(change);
    case 'join': return current && {
      entries: merge(current.entries, validate(change).entries),
      subscriptions: merge(current.subscriptions, validate(change).subscriptions)
    };
    case 'subscription_stop': if (!validDate(change.date) || typeof change.id !== 'string') throw new Error('invalid'); break;
    case 'delete': if (typeof change.id !== 'string') throw new Error('invalid'); break;
  }
  if (!current) return null;
  if (change?.action === 'import') validate({ entries: change.entries });
  if (change?.action === 'save') validate({ entries: [change.entry] });
  if (change?.action === 'subscription_add') validate({ entries: [], subscriptions: [change.rule] });
  return validate(apply(current, change));
}
