import { getKey } from './source.ts';

// The history page needs the key: without one, go and sign in first.
if (!getKey()) location.replace('/');
