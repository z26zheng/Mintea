export type BulkPicker = 'category' | 'tag' | 'untag' | 'actions' | 'hide' | 'merchant-account' | 'merchant';

type PickerState = { picker: BulkPicker | null; nextPicker: BulkPicker | null };
type PickerAction =
  | { type: 'open'; picker: BulkPicker | null }
  | { type: 'dismiss-first'; picker: BulkPicker }
  | { type: 'cancel-dismissal' }
  | { type: 'dismissed' };

export const closedBulkPicker: PickerState = { picker: null, nextPicker: null };

export function transitionBulkPicker(state: PickerState, action: PickerAction): PickerState {
  switch (action.type) {
    case 'open':
      return action.picker === null ? closedBulkPicker : { picker: action.picker, nextPicker: null };
    case 'dismiss-first':
      if ((state.picker !== 'actions' && state.picker !== 'merchant-account') || state.nextPicker) return state;
      return { ...state, nextPicker: action.picker };
    case 'cancel-dismissal':
      return state.nextPicker ? { ...state, nextPicker: null } : state;
    case 'dismissed':
      return state.nextPicker ? { picker: state.nextPicker, nextPicker: null } : state;
  }
}
