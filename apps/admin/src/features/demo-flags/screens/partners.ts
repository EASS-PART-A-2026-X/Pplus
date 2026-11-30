import { defineScreen } from '../types';

export const partnersFlags = defineScreen({
  key: 'partners',
  name: 'Customers & suppliers',
  paths: ['/customers', '/suppliers'],
  flags: [],
});
