import { inspectBook, type Book } from './model';
self.onmessage = ({ data }: { data: { book: Book; active: string } }) =>
  self.postMessage(inspectBook(data.book, data.active));
