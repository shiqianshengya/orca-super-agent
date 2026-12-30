export type ChildTerminationReporter = {
    report: () => void;
    reportIf: (confirmed: boolean) => void;
};
export declare function createChildTerminationReporter(callback?: () => void, secondary?: () => void): ChildTerminationReporter;
//# sourceMappingURL=child-termination-reporter.d.ts.map