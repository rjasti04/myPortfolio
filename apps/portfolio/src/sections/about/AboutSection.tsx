import { Disciplines } from "@/components/Disciplines";
import { Icon } from "@/components/Icon";
import { NextSection } from "@/components/NextSection";
import { SectionLink } from "@/components/SectionLink";
import { TerminalPanel } from "@/features/terminal/TerminalPanel";
import { Skills } from "./Skills";
import { Stats } from "./Stats";

export default function AboutSection() {
  return (
    <>
      <h1 className="sr-only">About</h1>
      <div className="hero">
        <div className="hero-text">
          <Disciplines />
          <p className="hero-description">
            Data engineer with 8+ years building high-throughput services, OLAP/OLTP databases and middleware. I
            specialize in supply chain data (ERP, WMS, TMS), turning many operational sources into one scalable data
            warehouse, and in tuning SQL Server, PostgreSQL and Redshift.
          </p>
          <div className="hero-buttons">
            <SectionLink to="resume" className="nav-cta btn hero-resume-btn" id="hero-resume-btn" data-spring-hover="">
              Resume
              <Icon name="file-lines" />
            </SectionLink>
            <SectionLink
              to="ai"
              className="nav-cta btn btn-outline hero-chat-btn"
              id="hero-chat-btn"
              data-spring-hover=""
            >
              Ask my AI
              <Icon name="robot" />
            </SectionLink>
          </div>
        </div>
        <TerminalPanel />
      </div>
      <Stats />
      <Skills />
      <NextSection to="resume" />
    </>
  );
}
