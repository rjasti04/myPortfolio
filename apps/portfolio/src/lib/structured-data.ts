interface Image {
  url: string;
  width: number;
  height: number;
}

export interface ResumeIdentity {
  person: { name: string; jobTitle: string; description: string; url: string; image: Image; sameAs: string[] };
  site: { url: string; name: string; pageName: string; description: string; inLanguage: string; primaryImage: Image };
}

const imageObject = ({ url, width, height }: Image) => ({ "@type": "ImageObject", url, width, height });

/** The schema.org graph search engines read: the person, the site and this page. */
export function structuredData({ person, site }: ResumeIdentity) {
  const id = (name: string) => ({ "@id": `${site.url}#${name}` });
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Person",
        ...id("person"),
        name: person.name,
        jobTitle: person.jobTitle,
        description: person.description,
        url: person.url,
        image: imageObject(person.image),
        sameAs: person.sameAs,
      },
      {
        "@type": "WebSite",
        ...id("website"),
        url: site.url,
        name: site.name,
        description: site.description,
        publisher: id("person"),
        inLanguage: site.inLanguage,
      },
      {
        "@type": "WebPage",
        ...id("webpage"),
        url: site.url,
        name: site.pageName,
        description: site.description,
        isPartOf: id("website"),
        about: id("person"),
        primaryImageOfPage: imageObject(site.primaryImage),
        inLanguage: site.inLanguage,
      },
    ],
  };
}
