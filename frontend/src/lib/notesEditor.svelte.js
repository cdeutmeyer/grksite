export const notesEditor = $state({
	note: null,
	content: '',
	dirty: false,
	loading: false,
	error: null,
	saveState: ''
});

export function canEditNote(user, note = notesEditor.note) {
	return Boolean(user && note?.user && user.id === note.user.id);
}

export function setEditorNote(note) {
	notesEditor.note = note;
	notesEditor.content = note?.content ?? '';
	notesEditor.dirty = false;
	notesEditor.error = null;
	notesEditor.saveState = '';
	notesEditor.loading = false;
}

export function clearEditor() {
	notesEditor.note = null;
	notesEditor.content = '';
	notesEditor.dirty = false;
	notesEditor.error = null;
	notesEditor.saveState = '';
	notesEditor.loading = false;
}

export function onContentChange(html) {
	notesEditor.content = html;
	notesEditor.dirty = true;
	if (notesEditor.saveState === 'saved') notesEditor.saveState = '';
}
