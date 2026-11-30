export interface Section {
  id: string;
  text: string;
}

export interface Chapter {
  title: string;
  sections: Section[];
}

export interface Book {
  title: string;
  chapters: Chapter[];
}
