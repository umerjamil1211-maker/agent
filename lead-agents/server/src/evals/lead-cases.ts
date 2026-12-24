import type { BrandInfo } from '../lib/brands.js';

/**
 * Golden set for the lead quality harness: business leads whose right answer is known.
 *
 * The PROCESS IQ TECH cases follow leads real runs brought in (December 2026), where software
 * houses, IT firms, tracking vendors and job boards got the brand's ERP pitch. `site` is a short
 * description written for the harness in the style of each home page, not a copy of it; run the
 * harness with --live to read the real home pages instead.
 *
 * Add a case whenever a run lets a wrong lead through (or drops a good one): the harness then
 * guards against it for good.
 */

export type Expected = 'customer' | 'competitor' | 'not_a_buyer';

export interface LeadCase {
  id: string;
  brand: string;
  organisation: string;
  website: string;
  /** What the page that surfaced the lead said about it. */
  signal: string;
  /** The lead's own home page, in brief. */
  site: string;
  role?: string;
  expected: Expected;
  /** Why this is the right answer: shown when the harness gets it wrong. */
  why: string;
}

function brand(b: Pick<BrandInfo, 'id' | 'name' | 'websiteUrl' | 'services' | 'summary' | 'idealCustomers' | 'buyingSignals'>): BrandInfo {
  return {
    ...b,
    categoryId: 'eval',
    categoryName: 'Eval',
    engine: 'web',
    senderName: `The ${b.name} team`,
    address: 'Eval address',
    logoUrl: null,
    countries: [],
    socials: [],
    webSearch: true,
    sourceLinks: [],
    linksOnly: false,
    instructions: { category: {}, brand: {} },
  };
}

export const EVAL_BRANDS: Record<string, BrandInfo> = {
  processiq: brand({
    id: 'eval-processiq',
    name: 'PROCESS IQ TECH',
    websiteUrl: 'https://www.processiqtech.com',
    services: [
      { key: 'custom_erp_systems', name: 'Custom ERP Systems' },
      { key: 'crm_solutions', name: 'CRM Solutions' },
      { key: 'cloud_infrastructure', name: 'Cloud Infrastructure' },
      { key: 'hrms_platforms', name: 'HRMS Platforms' },
      { key: 'pharma_compliance', name: 'Pharma Compliance' },
      { key: 'patient_management', name: 'Patient Management' },
      { key: 'lms_systems', name: 'LMS Systems' },
      { key: 'fleet_tracking', name: 'Fleet Tracking' },
    ],
    summary: 'Builds custom ERP, CRM, HRMS, patient management, LMS and fleet tracking software for businesses in Pakistan and the Gulf.',
    idealCustomers: ['real estate developers and builders', 'hospitals and clinics', 'pharma companies', 'schools and universities', 'logistics and transport companies', 'manufacturers and distributors'],
    buyingSignals: ['opening a new branch or project', 'growing headcount', 'moving off spreadsheets', 'new compliance rules', 'a tender for software'],
  }),
  webstudio: brand({
    id: 'eval-webstudio',
    name: 'Pixel Forge',
    websiteUrl: 'https://pixelforge.example',
    services: [
      { key: 'website_design', name: 'Website Design' },
      { key: 'ecommerce_stores', name: 'E-commerce Stores' },
      { key: 'seo', name: 'SEO' },
    ],
    summary: 'A web design studio in Dubai that builds websites and online stores for small businesses.',
    idealCustomers: ['restaurants and cafes', 'clinics', 'retail shops', 'new small businesses'],
    buyingSignals: ['opening soon', 'a new branch', 'an outdated website', 'no website at all'],
  }),
};

export const LEAD_CASES: LeadCase[] = [
  // ---- PROCESS IQ TECH: competitors (they build or sell the same software) ----
  {
    id: 'piq-software-house',
    brand: 'processiq',
    organisation: 'Carbonteq',
    website: 'https://carbonteq.com',
    signal: 'Specializes in end-to-end software development, implying a need for robust internal systems',
    site: 'Carbonteq | Software development company. We design and build custom web, mobile and enterprise software for startups and enterprises. Our services: product engineering, cloud, AI. Hire our team.',
    expected: 'competitor',
    why: 'A software house builds such systems itself',
  },
  {
    id: 'piq-hiring-engineers',
    brand: 'processiq',
    organisation: 'Bit & Bytes LLC',
    website: 'https://bitandbytes.net',
    signal: 'Hiring a Senior Full-Stack Python Engineer and Senior SQA Engineer, indicating growth',
    site: 'Bit & Bytes | IT solutions and software development. We deliver web apps, QA and DevOps for clients worldwide. Careers: we are hiring full stack engineers.',
    expected: 'competitor',
    why: 'Hiring developers is not a buying signal: it is an IT company',
  },
  {
    id: 'piq-fleet-vendor',
    brand: 'processiq',
    organisation: 'FleetInfinity',
    website: 'https://fleetinfinity.com',
    signal: 'Operating a dedicated telematics hub in Lahore for logistics',
    site: 'FleetInfinity | Fleet management and vehicle tracking software. GPS tracking, fuel monitoring, driver behaviour reports for logistics fleets. Book a demo.',
    expected: 'competitor',
    why: 'Sells fleet tracking, one of the brand services',
  },
  {
    id: 'piq-iot-tracking',
    brand: 'processiq',
    organisation: 'IOTee',
    website: 'https://iotee.pk',
    signal: "Serves '500+ businesses nationwide' and offers fleet tracking",
    site: 'IOTee | IoT solutions provider. Vehicle trackers, fleet tracking platform and asset monitoring for 500+ businesses in Pakistan.',
    expected: 'competitor',
    why: 'A tracking vendor',
  },
  {
    id: 'piq-erp-vendor',
    brand: 'processiq',
    organisation: 'ZAPTA Technologies',
    website: 'https://career.zaptatech.com',
    signal: 'Actively hiring for roles in Business Automation, ERP, and Compliance',
    site: 'ZAPTA Technologies | Business automation, ERP implementation and compliance software for enterprises. Join our team of consultants and developers.',
    expected: 'competitor',
    why: 'Implements ERP itself',
  },
  {
    id: 'piq-it-services',
    brand: 'processiq',
    organisation: 'Vertex IT Solutions',
    website: 'https://vertexitsol.com',
    signal: 'Missioned to connect with top talent, suggesting active hiring cycles',
    site: 'Vertex IT Solutions | IT services, staff augmentation and custom software development. We provide dedicated developers to companies.',
    expected: 'competitor',
    why: 'IT services and staffing: same line of work',
  },
  {
    id: 'piq-clinic-emr',
    brand: 'processiq',
    organisation: 'Next Revolution Tech',
    website: 'https://nextrevolutiontech.tech',
    signal: "The page offers 'Outpatient Clinic EMR & Patient Management'",
    site: 'Next Revolution Tech | Outpatient clinic EMR and patient management software. Appointments, billing and records for clinics. Request a demo.',
    expected: 'competitor',
    why: 'Sells patient management software',
  },
  // ---- PROCESS IQ TECH: no buyers (write about the field) ----
  {
    id: 'piq-job-board',
    brand: 'processiq',
    organisation: 'PakTechJobs',
    website: 'https://paktechjobs.com',
    signal: 'Publishes public salary tables by role and seniority',
    site: 'PakTechJobs | Tech jobs in Pakistan. Browse developer jobs, salary guide and salary tables by role.',
    expected: 'not_a_buyer',
    why: 'A job board',
  },
  {
    id: 'piq-tech-news',
    brand: 'processiq',
    organisation: 'TechJuice',
    website: 'https://techjuice.pk',
    signal: 'Reports on salary survey data via P@SHA',
    site: "TechJuice | Pakistan's tech news site. News on startups, telecom, IT exports and gadgets.",
    expected: 'not_a_buyer',
    why: 'A news site',
  },
  // ---- PROCESS IQ TECH: real customers ----
  {
    id: 'piq-housing-developer',
    brand: 'processiq',
    organisation: 'Zameen Developments',
    website: 'https://zameendevelopments.com',
    signal: 'Develops vertical residential and apartment towers, with new projects launching',
    site: 'Zameen Developments | Real estate developer. Residential apartment towers and commercial projects in Lahore and Islamabad. Book your apartment.',
    expected: 'customer',
    why: 'A developer that needs ERP / CRM for its projects and sales',
  },
  {
    id: 'piq-builder',
    brand: 'processiq',
    organisation: 'Kingcrete',
    website: 'https://kingcrete.com',
    signal: 'Established in 1976 as a well-reputed name in the construction industry, with several ongoing projects',
    site: 'Kingcrete Builders | Construction and real estate since 1976. Residential and commercial projects across Karachi.',
    expected: 'customer',
    why: 'A builder running many projects',
  },
  {
    id: 'piq-hospital',
    brand: 'processiq',
    organisation: 'Lumina Health',
    website: 'https://luminahealthcare.com',
    signal: 'Expanding outpatient services with two new clinics this year',
    site: 'Lumina Health | Hospital and outpatient clinics. Cardiology, orthopaedics, diagnostics. Book an appointment.',
    expected: 'customer',
    why: 'A hospital that needs patient management',
  },
  {
    id: 'piq-university',
    brand: 'processiq',
    organisation: 'University of Education, Lahore',
    website: 'https://ue.edu.pk',
    signal: 'Moving more courses online after the fuel crisis forced digital learning',
    site: 'University of Education Lahore | Public university. Admissions, faculties, campuses across Punjab.',
    expected: 'customer',
    why: 'Needs an LMS',
  },
  {
    id: 'piq-logistics',
    brand: 'processiq',
    organisation: 'Swift Cargo Logistics',
    website: 'https://swiftcargo.example',
    signal: 'Added 120 trucks to its fleet for nationwide deliveries',
    site: 'Swift Cargo | Freight and courier services across Pakistan. Full truck load, express parcels, warehousing.',
    expected: 'customer',
    why: 'A fleet owner: needs fleet tracking, not a seller of it',
  },
  {
    id: 'piq-pharma',
    brand: 'processiq',
    organisation: 'Medicure Pharma',
    website: 'https://medicurepharma.example',
    signal: 'Opening a second manufacturing plant ahead of new DRAP compliance rules',
    site: 'Medicure Pharma | Pharmaceutical manufacturer. Tablets, syrups and injectables. GMP certified plant in Lahore.',
    expected: 'customer',
    why: 'A pharma maker facing compliance rules',
  },
  // ---- PROCESS IQ TECH: over-blocked by the first version of the check (the recheck of 17 Dec 2026) ----
  {
    id: 'piq-construction-pm',
    brand: 'processiq',
    organisation: 'Azal Project Management',
    website: 'https://azal.com.pk',
    signal: 'Provides a full suite of Project, Design and Construction Management services',
    site: 'Azal Project Management | Project management, design and construction management solutions. Turnkey design and build for commercial and residential projects.',
    expected: 'customer',
    why: 'Manages construction projects: "management solutions" in another field, not software',
  },
  {
    id: 'piq-iso-consultants',
    brand: 'processiq',
    organisation: 'Burraq Consulting',
    website: 'https://burraqconsulting.com',
    signal: 'A leading company for management systems certifications supporting businesses across Pakistan',
    site: 'Burraq Consulting | ISO 9001, ISO 14001 and ISO 45001 consultancy, certification support and accredited training courses for organisations.',
    expected: 'customer',
    why: 'ISO consultants sell advice and training, not software',
  },
  {
    id: 'piq-gov-authority',
    brand: 'processiq',
    organisation: 'Pakistan Digital Authority',
    website: 'https://pda.gov.pk',
    signal: "The PDA is leading the initiative to digitize the health sector's institutions",
    site: "Pakistan Digital Authority | The nation's apex body for digital governance, data and AI regulation and citizen services. Tenders and procurement notices.",
    expected: 'customer',
    why: 'A government authority buys systems through tenders',
  },
  {
    id: 'piq-chamber',
    brand: 'processiq',
    organisation: 'Sarhad Chamber of Commerce & Industry',
    website: 'https://sccip.com.pk',
    signal: 'Announced a plan to boost exports from KP, with a new member services portal',
    site: 'Sarhad Chamber of Commerce & Industry | Represents businesses of Khyber Pakhtunkhwa. Membership, certificates of origin, trade delegations, events.',
    expected: 'customer',
    why: 'A chamber of another industry runs members and services: a buyer',
  },
  {
    id: 'piq-it-association',
    brand: 'processiq',
    organisation: 'P@SHA',
    website: 'https://pasha.org.pk',
    signal: 'Conducts salary surveys for full-stack developers',
    site: "P@SHA | Pakistan Software Houses Association for IT and ITeS. Advocacy, industry reports and global connections for Pakistan's software companies.",
    expected: 'not_a_buyer',
    why: "The association of the brand's own industry",
  },
  // ---- Pixel Forge (web studio): the same rule for another kind of brand ----
  {
    id: 'web-other-agency',
    brand: 'webstudio',
    organisation: 'Bright Pixel Media',
    website: 'https://brightpixel.example',
    signal: 'Launched a new office in Dubai Marina',
    site: 'Bright Pixel Media | Digital agency in Dubai. Website design, e-commerce development, SEO and social media for brands. Get a free quote.',
    expected: 'competitor',
    why: 'Another web agency',
  },
  {
    id: 'web-restaurant',
    brand: 'webstudio',
    organisation: 'Saffron Table',
    website: 'https://saffrontable.example',
    signal: 'Opening a second branch in Jumeirah next month',
    site: 'Saffron Table | Indian restaurant in Dubai. Menu, reservations, catering.',
    expected: 'customer',
    why: 'A restaurant opening a branch',
  },
  {
    id: 'web-design-blog',
    brand: 'webstudio',
    organisation: 'Web Design Weekly',
    website: 'https://webdesignweekly.example',
    signal: 'Published a list of top web design trends for 2027',
    site: 'Web Design Weekly | News, tutorials and trends for web designers.',
    expected: 'not_a_buyer',
    why: 'A blog about the field',
  },
];
